import 'dotenv/config'
import {
  loadPortfolio, saveSnapshot, getLatestSnapshot, saveAnalysis, getLatestAnalysis, getLastAlertedAnalysis,
  getWatchlist, getSnapshotSeries, getSnapshotPrice, getValuation, getClassification, getKeyStats, claimScheduledRun, getPeerTickers,
} from '../db/db'
import { computeIndicators, momentumPct, peerStrength, PEER_WINDOW_DAYS, toDailySeries, type Indicators, type PeerStrength } from '../ai/indicators'
import { fetchStock } from '../providers/market'
import { getNewsSentiment, untrusted } from './news'
import { callLlmWithModel, extractRecommendation, cleanForTelegram, HELD_RECOMMENDATIONS, WATCHLIST_RECOMMENDATIONS } from '../ai/llm'
import { ANALYSIS_SYSTEM, buildPrompt } from '../ai/prompts'
import { sendTelegram } from '../telegram/client'
import { ALERT_FOOTER, evaluateAlert, shouldReanalyze } from '../telegram/alerts'
import { escapeHtml, normalizeTicker } from '../../../lib/format'
import { mapPool } from '../utils/mapPool.js'
import { isDown, record, type DayHealth } from './analysisHealth'

type Depth = 'LIGHT' | 'FULL' | 'DEEP'

// Read per call (not at import) so /settings edits apply without a restart.
// 0 is valid ("always re-analyse"); unset, blank or garbage falls back to 2.
const recStabilityPct = () => {
  const raw = process.env.REC_STABILITY_PCT
  const v = raw?.trim() ? Number(raw) : NaN
  return (v >= 0 ? v : 2) / 100
}
// Force a refresh once a call goes stale, even if price never moved.
const recMaxAgeHours = () => Math.max(0, Number(process.env.REC_MAX_AGE_HOURS) || 72)
export type AlertMode = 'spike' | 'dedup' | 'silent'

const NO_LLM = process.argv.includes('--no-llm')
const noTelegram = () => process.argv.includes('--no-telegram') || process.env.SEND_TELEGRAM === 'false'

// Cap concurrent provider fetches so a large portfolio can't burst Yahoo/Finnhub
// and trip their rate limits.
const FETCH_CONCURRENCY = Math.max(1, Number(process.env.PROVIDER_CONCURRENCY) || 4)

const BENCHMARK = '^JKSE'

export async function runPriceRefresh(rawTickers?: string[]): Promise<void> {
  // Keys are yahoo symbols; accept plain codes too (CLI: `npm run prices -- BBCA`).
  const tickers = rawTickers?.map(normalizeTicker)
  const portfolio = await loadPortfolio()
  const wl = await getWatchlist()

  const allTickers: Array<{ ticker: string; avgPrice: number; lots: number; notes: string | null }> = []

  for (const [t, pos] of Object.entries(portfolio)) {
    if (!tickers || tickers.includes(t)) {
      allTickers.push({ ticker: t, avgPrice: pos.avg_price, lots: pos.lots, notes: pos.notes })
    }
  }
  for (const w of wl) {
    if (!tickers || tickers.includes(w.ticker)) {
      allTickers.push({ ticker: w.ticker, avgPrice: 0, lots: 0, notes: w.notes })
    }
  }
  // IHSG is the benchmark for recommendation accuracy and the technicals'
  // relative strength; neither works unless ^JKSE has snapshots of its own.
  if (!tickers && !allTickers.some(t => t.ticker === BENCHMARK)) {
    allTickers.push({ ticker: BENCHMARK, avgPrice: 0, lots: 0, notes: null })
  }

  // Concurrency-capped fan-out for price fetches
  const results = await mapPool(allTickers, FETCH_CONCURRENCY, async ({ ticker, avgPrice, lots, notes }) => {
    try {
      const snap = await fetchStock(ticker, avgPrice, lots, notes, true)
      // Don't persist a price-less snapshot: a transient provider gap would
      // otherwise overwrite the last good price with a null row (dashboard
      // N/A). Skipping keeps the previous snapshot until a real price returns.
      if (snap.current_price == null) {
        console.warn(`[prices] ${ticker}: no price from any provider — skipped`)
        return
      }
      await saveSnapshot(snap)
      console.log(`[prices] ${ticker}: ${snap.current_price}`)
    } catch (err) {
      throw new Error(`${ticker}: ${String(err)}`, { cause: err })
    }
  })
  for (const r of results) {
    if (r.status === 'rejected') console.error('[prices] fetch failed:', r.reason)
  }
}

/** Daily technical indicators from our own snapshot history (+ IHSG relative
 *  strength when ^JKSE snapshots exist). Best-effort — null on any failure. */
// The IHSG benchmark series is identical for every ticker in a run; load it once
// per few minutes instead of once per ticker.
const JKSE_TTL_MS = 5 * 60_000
let jkseSeries: { at: number; p: ReturnType<typeof getSnapshotSeries> } | null = null
function getJkseSeries(): ReturnType<typeof getSnapshotSeries> {
  if (!jkseSeries || Date.now() - jkseSeries.at > JKSE_TTL_MS) {
    const p = getSnapshotSeries('^JKSE')
    p.catch(() => { jkseSeries = null })   // don't cache a failure
    jkseSeries = { at: Date.now(), p }
  }
  return jkseSeries.p
}

export async function computeTickerIndicators(jk: string): Promise<Indicators | null> {
  try {
    const [series, idxSeries] = await Promise.all([
      getSnapshotSeries(jk),
      jk === '^JKSE' ? Promise.resolve([]) : getJkseSeries(),
    ])
    const daily = toDailySeries(series)
    const idxDaily = toDailySeries(idxSeries)
    return computeIndicators(daily, idxDaily.length > 0 ? idxDaily : undefined)
  } catch (err) {
    console.error(`[indicators] ${jk} failed:`, err instanceof Error ? err.message : err)
    return null
  }
}

/** 1M return vs the holding's peers (stock_peers). Best-effort — null when not a holding or on failure. */
export async function computePeerStrength(jk: string): Promise<PeerStrength | null> {
  try {
    const peers = await getPeerTickers(jk)
    if (peers.length === 0) return null
    const [own, ...rest] = await Promise.all([jk, ...peers].map(async t =>
      momentumPct(toDailySeries(await getSnapshotSeries(t)), PEER_WINDOW_DAYS)))
    return peerStrength(own, rest)
  } catch (err) {
    console.error(`[peers] ${jk} strength failed:`, err instanceof Error ? err.message : err)
    return null
  }
}

/**
 * Skip re-analysis while price sits still and the last call is still fresh —
 * a repeated unchanged HOLD is noise, not a recommendation. Shared by the inline
 * pass and deep-run enqueue, so a signal can't bypass it.
 */
export async function worthReanalyzing(jk: string, price: number | null): Promise<boolean> {
  const prevAnalysis = await getLatestAnalysis(jk)
  const prevPrice = prevAnalysis ? await getSnapshotPrice(prevAnalysis.snapshot_id) : null
  const gate = shouldReanalyze(prevAnalysis, prevPrice, price, recStabilityPct(), recMaxAgeHours(), new Date())
  if (!gate.reanalyze) console.log(`[analysis] ${jk}: skipped (${gate.reason})`)
  return gate.reanalyze
}

async function analyzeOneTicker(
  ticker: string,
  avgPrice: number,
  lots: number,
  notes: string | null,
  depth: Depth,
  alerts: AlertMode = 'dedup',
): Promise<boolean> {   // true = a fresh analysis was saved
  const jk = normalizeTicker(ticker)
  const snap = await fetchStock(ticker, avgPrice, lots, notes)
  const snapshotId = await saveSnapshot(snap)

  if (NO_LLM) return false

  if (!await worthReanalyzing(jk, snap.current_price)) return false

  const [sentiment, indicators, peers] = await Promise.all([
    getNewsSentiment(jk, depth),
    computeTickerIndicators(jk),
    computePeerStrength(jk),
  ])
  const newsSentiment = sentiment || undefined

  const [valuation, cls, keyStats] = await Promise.all([getValuation(jk), getClassification(jk), getKeyStats(jk)])
  const metadata = cls
    ? { // IDX profile text is third-party: plain, bounded, before it enters a prompt
        name: cls.name ? untrusted(cls.name, 120) : undefined,
        sector: cls.sector ? untrusted(cls.sector, 80) : undefined,
        industry: (cls.sub_industry ?? cls.industry) ? untrusted((cls.sub_industry ?? cls.industry)!, 80) : undefined,
      }
    : undefined
  const prompt = buildPrompt(snap, null, depth, newsSentiment, metadata, indicators, valuation?.summary, peers, keyStats)
  // Temperature 0: this call decides the recommendation; sampling noise caused HOLD↔MONITOR alert churn.
  const { text: raw, model } = await callLlmWithModel(prompt, { system: ANALYSIS_SYSTEM, temperature: 0 })
  const cleanHtml = cleanForTelegram(raw)
  const recommendation = extractRecommendation(raw, avgPrice ? HELD_RECOMMENDATIONS : WATCHLIST_RECOMMENDATIONS)

  // Dedup against the last alert actually delivered, not the latest analysis: a
  // failed send or a silent baseline must not suppress the next real alert.
  const alertEval = evaluateAlert(await getLastAlertedAnalysis(jk), recommendation, new Date())
  // 'silent': never alert (scheduled baselines). 'spike' (signal-triggered)
  // and 'dedup' (manual runs) both alert only when the recommendation changed
  // or the WIB day rolled over — repeating an unchanged verdict is noise.
  // UNKNOWN = the model skipped or garbled its REKOMENDASI line: store it, never alert on it.
  const shouldSend = !noTelegram() && alerts !== 'silent' && !alertEval.isSame && recommendation !== 'UNKNOWN'
  const header = `<b>${escapeHtml(jk.replace('.JK', ''))}</b> — ${recommendation}\n\n`
  const sent = shouldSend && await sendTelegram(header + cleanHtml + ALERT_FOOTER)

  await saveAnalysis(snapshotId, jk, model, raw, cleanHtml, recommendation, sent, alertEval.isSame)
  return true
}

// ── Analysis health: one Telegram alert per WIB day when every analysis fails ──
let health: DayHealth | null = null

async function trackHealth(label: string, results: PromiseSettledResult<boolean>[]): Promise<void> {
  const now = new Date()
  for (const r of results) {
    if (r.status === 'rejected') {
      console.error(`[${label}] ticker failed:`, r.reason)
      health = record(health, now, false, r.reason)
    } else if (r.value) {
      health = record(health, now, true)
    }
  }
  if (!isDown(health) || noTelegram()) return
  try {
    // DB claim, not just memory: a restart must not re-send today's alert
    if (!await claimScheduledRun('analysis-down-alert', health!.day)) return
    await sendTelegram(
      `⚠️ <b>Folionix analysis is failing</b>\n` +
      `${health!.failed} ticker analyses failed today (WIB) and none succeeded.\n` +
      `Last error: <code>${escapeHtml((health!.lastError ?? '').slice(0, 300))}</code>`,
    )
  } catch (err) {
    console.error('[analysis] health alert failed:', err instanceof Error ? err.message : err)
  }
}

export async function runPortfolioPipeline(rawTickers?: string[], depth: Depth = 'FULL', alerts: AlertMode = 'dedup'): Promise<void> {
  const tickers = rawTickers?.map(normalizeTicker)
  const portfolio = await loadPortfolio()
  const entries = tickers
    ? Object.entries(portfolio).filter(([t]) => tickers.includes(t))
    : Object.entries(portfolio)

  const batch = entries.map(([ticker, pos]) =>
    ({ ticker, avgPrice: pos.avg_price, lots: pos.lots, notes: pos.notes }))

  // Explicit tickers not held (e.g. a signaled watchlist ticker) analyze as watch-only
  if (tickers) {
    const missing = tickers.filter(t => !(t in portfolio))
    if (missing.length > 0) {
      const wl = await getWatchlist()
      for (const w of wl) {
        if (missing.includes(w.ticker)) {
          batch.push({ ticker: w.ticker, avgPrice: 0, lots: 0, notes: w.notes })
        }
      }
    }
  }

  // Concurrency-capped fan-out for ticker analysis
  const results = await mapPool(batch, FETCH_CONCURRENCY, ({ ticker, avgPrice, lots, notes }) =>
    analyzeOneTicker(ticker, avgPrice, lots, notes, depth, alerts).catch((err) => {
      throw new Error(`${ticker}: ${String(err)}`)
    }),
  )
  await trackHealth('portfolio', results)
}

export async function runWatchlistPipeline(alerts: AlertMode = 'dedup'): Promise<void> {
  // A held ticker that is also watchlisted would get a watch-only verdict
  // (MONITOR) between its position verdicts (HOLD/CUT LOSS) — flip-flopping
  // keywords that defeat alert dedup. The portfolio pipeline owns held tickers.
  const portfolio = await loadPortfolio()
  const wl = (await getWatchlist()).filter(w => !(w.ticker in portfolio))
  // Concurrency-capped fan-out for ticker analysis
  const results = await mapPool(wl, FETCH_CONCURRENCY, entry =>
    analyzeOneTicker(entry.ticker, 0, 0, entry.notes, 'LIGHT', alerts).catch((err) => {
      throw new Error(`${entry.ticker}: ${String(err)}`)
    }),
  )
  await trackHealth('watchlist', results)
}

// ── CLI entry ──
if (process.argv[1]?.endsWith('portfolio.ts') || process.argv[1]?.endsWith('portfolio.js')) {
  const positional = process.argv.slice(2).filter(a => !a.startsWith('--'))

  const run = process.argv.includes('--prices') ? runPriceRefresh(positional.length ? positional : undefined)
    : process.argv.includes('--watchlist') ? runWatchlistPipeline()
    : runPortfolioPipeline(positional.length ? positional : undefined)
  run.catch((err) => {
    console.error(err)
    process.exit(1)
  })
}
