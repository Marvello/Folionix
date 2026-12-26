import 'dotenv/config'
import YahooFinance from 'yahoo-finance2'
import { calcPnl, normalizeTicker, WIB } from '../../../lib/format'
import { getForexRatesToIdr, getLatestSnapshot } from '../db/db'
import type { SnapshotInput } from '../db/db'
import { fetchFinnhubQuote } from './finnhub'
import { withRetry } from '../utils/retry'


// v3 exports the YahooFinance class as default; one shared instance keeps the
// cookie/crumb jar warm across tickers.
// yahoo-finance2 sets no request timeout; give every fetch its own so a stalled
// connection can't hang the runner loop.
const YAHOO_TIMEOUT_MS = 20_000
const yf = new YahooFinance({
  suppressNotices: ['yahooSurvey'],
  fetch: (url, init) => fetch(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(YAHOO_TIMEOUT_MS) }),
})

/** Time of IHSG's last trade (yahoo `regularMarketTime`); null when yahoo fails. */
export async function fetchLastTradeAt(symbol = '^JKSE'): Promise<Date | null> {
  try {
    const quote = await withRetry(() => yf.quote(symbol), 2, 500)
    return quote.regularMarketTime ?? null
  } catch (err) {
    console.error(`[market] last-trade lookup for ${symbol} failed:`, err instanceof Error ? err.message : err)
    return null
  }
}

/**
 * Yahoo divides an IDR share price by a book value per share reported in the
 * issuer's *financial* currency, so USD reporters (most IDX coal/mining names)
 * come back with a P/B inflated by the USD/IDR rate — AADI at 19,786 instead
 * of ~1.1. Recompute from bookValue when the currencies disagree; return null
 * rather than a junk ratio when we cannot convert, so the analysis prompt
 * simply omits P/B instead of reasoning about a fabricated one.
 */
export function correctPriceToBook(q: {
  reportedPb: number | null
  price: number | null
  bookValue: number | null | undefined
  quoteCurrency: string | null | undefined
  financialCurrency: string | null | undefined
  fxToIdr: Map<string, number>
}): number | null {
  const { reportedPb, price, bookValue, quoteCurrency, financialCurrency, fxToIdr } = q
  if (reportedPb == null) return null
  // Currencies agree (or yahoo did not say) — the ratio is already consistent.
  if (!financialCurrency || !quoteCurrency || financialCurrency === quoteCurrency) return reportedPb
  if (quoteCurrency !== 'IDR') return null  // only IDR rates are maintained
  const rate = fxToIdr.get(financialCurrency)
  if (!rate || !price || !bookValue) return null
  const bookValueIdr = bookValue * rate
  return bookValueIdr > 0 ? price / bookValueIdr : null
}

/**
 * Same currency trap for dividends: yahoo's trailingAnnualDividendYield divides
 * a dividend paid in the *financial* currency by the IDR price, so USD reporters
 * read ~0% (AADI: 0.03 USD / 12,125 IDR). Recompute from the trailing rate when
 * the currencies disagree. Returns a fraction, like yahoo; null when we cannot
 * convert (better no yield than a fabricated one).
 */
export function correctDividendYield(q: {
  reportedYield: number | null
  dividendRate: number | null | undefined
  price: number | null
  quoteCurrency: string | null | undefined
  financialCurrency: string | null | undefined
  fxToIdr: Map<string, number>
}): number | null {
  const { reportedYield, dividendRate, price, quoteCurrency, financialCurrency, fxToIdr } = q
  if (reportedYield == null) return null
  if (!financialCurrency || !quoteCurrency || financialCurrency === quoteCurrency) return reportedYield
  if (quoteCurrency !== 'IDR') return null
  const rate = fxToIdr.get(financialCurrency)
  if (!rate || !price || dividendRate == null) return null
  return (dividendRate * rate) / price
}

/** USD/IDR et al., memoised for a few minutes — fetchStock runs per ticker. */
let fxCache: { at: number; rates: Map<string, number> } | null = null
async function fxRatesToIdr(): Promise<Map<string, number>> {
  if (fxCache && Date.now() - fxCache.at < 15 * 60_000) return fxCache.rates
  try {
    const rates = await getForexRatesToIdr()
    fxCache = { at: Date.now(), rates }
    return rates
  } catch (err) {
    console.warn('[market] forex rates unavailable:', err instanceof Error ? err.message : err)
    return fxCache?.rates ?? new Map()
  }
}

export async function fetchStock(
  ticker: string,
  avgPrice: number,
  lots: number,
  notes: string | null,
  force = false,
): Promise<SnapshotInput> {
  // Storage is keyed by the yahoo symbol ('BBCA.JK', '^JKSE') everywhere —
  // positions/watchlist/analyses/snapshots all carry the exchange suffix
  // (migration 024); the UI strips it for display only.
  const jkTicker = normalizeTicker(ticker)
  const storeTicker = jkTicker

  if (!force) {
    const cached = await getLatestSnapshot(storeTicker)
    if (cached?.fetched_at) {
      const age = (Date.now() - new Date(cached.fetched_at).getTime()) / 60_000
      if (age < Number(process.env.CACHE_MINUTES ?? 15)) {
        const { fetched_at: _fetched, ...snap } = cached   // keep id: saveSnapshot reuses the row
        return snap as unknown as SnapshotInput
      }
    }
  }

  let price: number | null = null
  let dayChange: number | null = null
  let dayChangePct: number | null = null
  let high52w: number | null = null
  let low52w: number | null = null
  let volume: number | null = null
  let marketCap: number | null = null
  let peRatio: number | null = null
  let pbRatio: number | null = null
  let dividendYield: number | null = null
  let dividendRate: number | null = null
  let bookValue: number | null = null
  let quoteCurrency: string | null = null
  let financialCurrency: string | null = null

  try {
    // 2 attempts, short delay — transient network blips only; a real outage
    // should fall through to the Finnhub fallback below quickly, not stall here.
    const quote = await withRetry(() => yf.quote(jkTicker), 2, 500)
    price = quote.regularMarketPrice ?? null
    dayChange = quote.regularMarketChange ?? null
    dayChangePct = quote.regularMarketChangePercent ?? null
    high52w = quote.fiftyTwoWeekHigh ?? null
    low52w = quote.fiftyTwoWeekLow ?? null
    volume = quote.regularMarketVolume ?? null
    marketCap = quote.marketCap ?? null
    // Fundamentals available directly from quote response
    peRatio = quote.trailingPE ?? null
    pbRatio = quote.priceToBook ?? null
    dividendYield = quote.trailingAnnualDividendYield ?? null
    dividendRate = quote.trailingAnnualDividendRate ?? null
    bookValue = quote.bookValue ?? null
    quoteCurrency = quote.currency ?? null
    financialCurrency = quote.financialCurrency ?? null
  } catch {
    // yfinance failed — try Finnhub fallback below
  }

  // yahoo's quote endpoint lags for freshly-listed tickers (new IPOs return a
  // null price there for days) while the chart endpoint already has data. Try
  // it before falling back to Finnhub so new listings still get a price.
  if (!price) {
    try {
      const chart = await withRetry(
        () => yf.chart(jkTicker, { period1: new Date(Date.now() - 7 * 86_400_000), interval: '1d' }),
        2,
        500,
      )
      const m = chart.meta
      price = m.regularMarketPrice ?? null
      high52w = high52w ?? m.fiftyTwoWeekHigh ?? null
      low52w = low52w ?? m.fiftyTwoWeekLow ?? null
      volume = volume ?? m.regularMarketVolume ?? null
      if (price != null && m.chartPreviousClose != null) {
        dayChange = price - m.chartPreviousClose
        dayChangePct = m.chartPreviousClose ? (dayChange / m.chartPreviousClose) * 100 : null
      }
    } catch {
      // chart failed too — fall through to Finnhub
    }
  }

  if (!price) {
    const fb = await fetchFinnhubQuote(jkTicker)
    if (fb) {
      // Finnhub symbols can collide with other exchanges' listings (quoted in
      // USD); reject a fallback price wildly off the last stored snapshot
      // rather than poisoning history — IDX daily limits cap moves at ~35%.
      const last = await getLatestSnapshot(storeTicker)
      const ref = last?.current_price
      if (ref == null || Math.abs(fb.c - ref) / ref <= 0.5) {
        price = fb.c
        dayChange = fb.d
        dayChangePct = fb.dp
        // fb.h / fb.l are Finnhub's DAY high/low, not a 52-week range: leave the
        // 52w fields null rather than corrupt dist_from_high/low downstream.
      } else {
        console.warn(`[market] rejected implausible Finnhub fallback for ${jkTicker}: ${fb.c} vs last ${ref}`)
      }
    }
  }

  if (financialCurrency && financialCurrency !== quoteCurrency) {
    const fxToIdr = await fxRatesToIdr()
    if (pbRatio != null) {
      pbRatio = correctPriceToBook({ reportedPb: pbRatio, price, bookValue, quoteCurrency, financialCurrency, fxToIdr })
    }
    dividendYield = correctDividendYield({
      reportedYield: dividendYield, dividendRate, price, quoteCurrency, financialCurrency, fxToIdr,
    })
  }

  const { pnl, pnlPct, totalPnl } = price
    ? calcPnl(price, avgPrice, lots)
    : { pnl: null, pnlPct: null, totalPnl: null }

  const position_status = pnl !== null
    ? (pnl > 0 ? 'PROFIT' : pnl < 0 ? 'LOSS' : 'BREAKEVEN')
    : null

  const dist_from_high = high52w && price ? ((price - high52w) / high52w) * 100 : null
  const dist_from_low = low52w && price ? ((price - low52w) / low52w) * 100 : null

  return {
    ticker: storeTicker,
    current_price: price,
    day_change: dayChange,
    day_change_pct: dayChangePct,
    high_52w: high52w,
    low_52w: low52w,
    market_cap_raw: marketCap,
    pe: peRatio,
    pb: pbRatio,
    // yahoo's trailingAnnualDividendYield is a fraction (0.05); the column is a percent (5).
    div_yield_pct: dividendYield != null ? dividendYield * 100 : null,
    volume,
    lots,
    avg_price: avgPrice,
    unrealized_pnl: pnl,
    unrealized_pnl_pct: pnlPct,
    total_pnl: totalPnl,
    position_status,
    dist_from_high,
    dist_from_low,
  } as SnapshotInput
}

// ── DIVIDEND SCHEDULE ──

export interface DividendDates {
  ex_date: string
  pay_date: string | null
  amount_per_share: number | null
}

/** Coerce a yahoo date field (Date or unix seconds) to a WIB YYYY-MM-DD, or null. */
function toWibDate(v: Date | number | null | undefined): string | null {
  if (v == null) return null
  const d = v instanceof Date ? v : new Date(v * 1000)
  if (Number.isNaN(d.getTime())) return null
  return d.toLocaleDateString('en-CA', { timeZone: WIB })
}

/** Next dividend ex/pay dates + per-share estimate for a ticker; null if none. */
export async function fetchDividendDates(ticker: string): Promise<DividendDates | null> {
  const jkTicker = normalizeTicker(ticker)
  const quote = await withRetry(() => yf.quote(jkTicker), 2, 500)
  const ex = toWibDate(quote.exDividendDate as Date | number | undefined)
  if (!ex) return null
  return {
    ex_date: ex,
    pay_date: toWibDate(quote.dividendDate as Date | number | undefined),
    amount_per_share: quote.trailingAnnualDividendRate ?? null,
  }
}

/** Yahoo trailing-annual dividend per share for a ticker; null when absent or 0. */
export async function fetchDividendAmount(ticker: string): Promise<number | null> {
  const jkTicker = normalizeTicker(ticker)
  const quote = await withRetry(() => yf.quote(jkTicker), 2, 500)
  const rate = quote.trailingAnnualDividendRate
  if (typeof rate !== 'number' || rate <= 0) return null
  // The rate is in the issuer's financial currency (AADI: 0.03 USD), not the
  // IDR quote currency — convert, or return null rather than a 18,000× wrong amount.
  const { currency, financialCurrency } = quote
  if (!financialCurrency || !currency || financialCurrency === currency) return rate
  if (currency !== 'IDR') return null
  const fx = (await fxRatesToIdr()).get(financialCurrency)
  return fx ? rate * fx : null
}

// ── FUNDAMENTALS ──

export interface KeyStats {
  forward_pe: number | null
  peg_ratio: number | null
  price_to_book: number | null
  enterprise_value: number | null
  book_value: number | null
  trailing_eps: number | null
  forward_eps: number | null
  profit_margins: number | null
  ebitda_margins: number | null
  return_on_equity: number | null
  revenue_growth: number | null
  earnings_growth: number | null
  current_ratio: number | null
  quick_ratio: number | null
  total_cash: number | null
  total_debt: number | null
  free_cashflow: number | null
  operating_cashflow: number | null
  target_mean: number | null
  target_high: number | null
  target_low: number | null
  recommendation_key: string | null
  analyst_count: number | null
  shares_outstanding: number | null
  float_shares: number | null
  held_pct_insiders: number | null
  held_pct_institutions: number | null
  change_52w: number | null
  // Valuation inputs (migration 049), IDR: market cap is quote currency; revenue
  // and EBITDA are converted from the financial currency like the cash/debt fields.
  market_cap: number | null
  total_revenue: number | null
  ebitda: number | null
  trailing_pe: number | null
}

/** Yahoo returns undefined for absent fields; the DB wants null. */
function n(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}
function s(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null
}

type RawSummary = {
  defaultKeyStatistics?: Record<string, unknown>
  financialData?: Record<string, unknown>
  summaryDetail?: Record<string, unknown>
  price?: Record<string, unknown>
}

/**
 * Same USD-financial-reporting problem as correctPriceToBook, but for a raw
 * per-share amount (book value, EPS) instead of a ratio: convert it into the
 * quote currency using the same fx map, or null when we cannot.
 */
function correctPerShare(
  value: number | null,
  financialCurrency: string | null,
  quoteCurrency: string | null,
  fxToIdr: Map<string, number>,
): number | null {
  if (value == null) return null
  if (!financialCurrency || !quoteCurrency || financialCurrency === quoteCurrency) return value
  if (quoteCurrency !== 'IDR') return null  // only IDR rates are maintained
  const rate = fxToIdr.get(financialCurrency)
  return rate ? value * rate : null
}

/** Pure mapping from a quoteSummary payload to KeyStats. Exported for tests. */
export function mapKeyStats(raw: RawSummary, fxToIdr: Map<string, number>): KeyStats {
  const k = raw.defaultKeyStatistics ?? {}
  const f = raw.financialData ?? {}
  const sd = raw.summaryDetail ?? {}
  const p = raw.price ?? {}
  const financialCurrency = s(f.financialCurrency)
  const quoteCurrency = s(sd.currency)
  const price = n(p.regularMarketPrice)
  const rawBookValue = n(k.bookValue)
  // Currency map for the fields below, because getting this wrong is silent:
  //  - quote currency (IDR for .JK), store raw: price_to_book's price input,
  //    trailing_eps, forward_eps, target_mean/high/low.
  //  - financial currency (USD for the coal names), convert via correctPerShare:
  //    book_value, enterprise_value, total_cash, total_debt, free_cashflow,
  //    operating_cashflow.
  //  - dimensionless (margins, ratios, growth, percentages, share counts): raw.
  // A new absolute-money field defaults to WRONG unless it is converted.
  const money = (v: number | null) => correctPerShare(v, financialCurrency, quoteCurrency, fxToIdr)
  return {
    forward_pe: n(k.forwardPE),
    peg_ratio: n(k.pegRatio),
    price_to_book: correctPriceToBook({
      reportedPb: n(k.priceToBook),
      price,
      bookValue: rawBookValue,
      quoteCurrency,
      financialCurrency,
      fxToIdr,
    }),
    enterprise_value: money(n(k.enterpriseValue)),
    book_value: money(rawBookValue),
    // Unlike bookValue, yahoo's trailingEps/forwardEps are already expressed
    // in the quote currency (verified: price / trailingEps reproduces yahoo's
    // own trailingPE for USD-reporting issuers too) - do not convert these.
    trailing_eps: n(k.trailingEps),
    forward_eps: n(k.forwardEps),
    profit_margins: n(k.profitMargins),
    ebitda_margins: n(f.ebitdaMargins),
    return_on_equity: n(f.returnOnEquity),
    revenue_growth: n(f.revenueGrowth),
    earnings_growth: n(f.earningsGrowth),
    current_ratio: n(f.currentRatio),
    quick_ratio: n(f.quickRatio),
    total_cash: money(n(f.totalCash)),
    total_debt: money(n(f.totalDebt)),
    free_cashflow: money(n(f.freeCashflow)),
    operating_cashflow: money(n(f.operatingCashflow)),
    target_mean: n(f.targetMeanPrice),
    target_high: n(f.targetHighPrice),
    target_low: n(f.targetLowPrice),
    recommendation_key: s(f.recommendationKey),
    analyst_count: n(f.numberOfAnalystOpinions),
    shares_outstanding: n(k.sharesOutstanding),
    float_shares: n(k.floatShares),
    held_pct_insiders: n(k.heldPercentInsiders),
    held_pct_institutions: n(k.heldPercentInstitutions),
    change_52w: n(k['52WeekChange']),
    market_cap: n(p.marketCap) ?? n(sd.marketCap),
    total_revenue: money(n(f.totalRevenue)),
    ebitda: money(n(f.ebitda)),
    // yahoo computes trailingPE from quote-currency EPS (see trailing_eps), so it is consistent.
    trailing_pe: n(sd.trailingPE),
  }
}

/**
 * Key statistics for one ticker. Returns null when the whole call fails; a
 * ticker with no analyst coverage still returns an object full of nulls,
 * which is a real answer and not an error.
 *
 * validateResult is off deliberately: strict schema validation discarded the
 * entire payload for HEAL.JK over three missing optional fields.
 */
export async function fetchKeyStats(ticker: string): Promise<KeyStats | null> {
  const symbol = normalizeTicker(ticker)
  try {
    const raw = await withRetry(() =>
      yf.quoteSummary(symbol,
        { modules: ['defaultKeyStatistics', 'financialData', 'summaryDetail', 'price'] },
        { validateResult: false }))
    return mapKeyStats(raw as RawSummary, await fxRatesToIdr())
  } catch (err) {
    console.error(`[market] keyStats ${symbol}:`, err instanceof Error ? err.message : err)
    return null
  }
}

export interface FinancialPeriod {
  period_end: string
  period_type: 'QUARTERLY' | 'ANNUAL'
  revenue: number | null
  cost_of_revenue: number | null
  gross_profit: number | null
  operating_income: number | null
  net_income: number | null
  eps: number | null
  gross_margin_pct: number | null
  operating_margin_pct: number | null
  net_margin_pct: number | null
  currency: string | null
}

/** Margin as a percentage, or null when the denominator is missing or zero. */
function marginPct(part: number | null, revenue: number | null): number | null {
  if (part == null || revenue == null || revenue === 0) return null
  const pct = (part / revenue) * 100
  return Number.isFinite(pct) ? Math.round(pct * 100) / 100 : null
}

/** Slice a Date, ISO string, or numeric epoch-seconds value to YYYY-MM-DD. */
function toDay(v: unknown): string | null {
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  if (typeof v === 'string' && v.length >= 10) return v.slice(0, 10)
  if (typeof v === 'number' && Number.isFinite(v)) return new Date(v * 1000).toISOString().slice(0, 10)
  return null
}

/**
 * Pure mapping of one yahoo income-statement row. Margins are computed here,
 * on write, so consumers (and a future prompt change) read one column instead
 * of redoing the arithmetic.
 */
export function mapFinancialPeriod(
  row: Record<string, unknown>, currency: string | null,
): FinancialPeriod {
  const revenue = n(row.totalRevenue)
  return {
    period_end: toDay(row.endDate) ?? '1970-01-01',
    period_type: 'QUARTERLY',
    revenue,
    cost_of_revenue: n(row.costOfRevenue),
    gross_profit: n(row.grossProfit),
    operating_income: n(row.operatingIncome),
    net_income: n(row.netIncome),
    eps: n(row.dilutedEPS) ?? n(row.basicEPS),
    gross_margin_pct: marginPct(n(row.grossProfit), revenue),
    operating_margin_pct: marginPct(n(row.operatingIncome), revenue),
    net_margin_pct: marginPct(n(row.netIncome), revenue),
    currency,
  }
}

/**
 * Recent quarterly income statements, newest first. [] when the issuer has
 * none published, which is the normal state for thin IDX small-caps.
 *
 * yahoo-finance2 prints a deprecation notice for this module and steers to
 * fundamentalsTimeSeries. It still returned 4 periods for 4 of 5 probed IDX
 * tickers. If it goes empty across the board, switch to fundamentalsTimeSeries
 * here; nothing above this function needs to change.
 */
export async function fetchFinancials(ticker: string): Promise<FinancialPeriod[]> {
  const symbol = normalizeTicker(ticker)
  try {
    const raw = await withRetry(() =>
      yf.quoteSummary(symbol,
        { modules: ['incomeStatementHistoryQuarterly', 'summaryDetail', 'financialData'] },
        { validateResult: false })) as {
          incomeStatementHistoryQuarterly?: { incomeStatementHistory?: Record<string, unknown>[] }
          summaryDetail?: { currency?: string }
          financialData?: { financialCurrency?: string }
        }
    const rows = raw.incomeStatementHistoryQuarterly?.incomeStatementHistory ?? []
    // The income statement is reported in the issuer's FINANCIAL currency, which
    // is USD for the IDX coal names (ADRO, PTBA, ITMG, AADI, MDKA) even though
    // summaryDetail.currency is always IDR for a .JK listing. Stamping the quote
    // currency here made the "not converted" disclaimer unreachable.
    const currency = s(raw.financialData?.financialCurrency)?.toUpperCase()
      ?? s(raw.summaryDetail?.currency)?.toUpperCase() ?? null
    return rows
      .map((r) => mapFinancialPeriod(r, currency))
      .filter((p) => p.period_end !== '1970-01-01')
      .sort((a, b) => b.period_end.localeCompare(a.period_end))
  } catch (err) {
    console.error(`[market] financials ${symbol}:`, err instanceof Error ? err.message : err)
    return []
  }
}

export interface SplitEvent {
  event_date: string
  ratio: number | null
}

type RawSplit = { date?: Date | string | number; numerator?: number; denominator?: number }

/**
 * Pure mapping of yahoo's split events. Ratio is stored as new shares per old
 * share: a 1-becomes-2 split is 2.0, a 1:10 reverse split is 0.1. Getting this
 * inverted would silently corrupt any future cost-basis adjustment.
 */
export function mapSplits(events: RawSplit[] | undefined): SplitEvent[] {
  if (!events) return []
  return events
    .map((e) => {
      const num = n(e.numerator)
      const den = n(e.denominator)
      const day = toDay(e.date)
      if (!day) return null
      return { event_date: day, ratio: num != null && den ? num / den : null }
    })
    .filter((x): x is SplitEvent => x !== null)
    .sort((a, b) => b.event_date.localeCompare(a.event_date))
}

/** Split events for a ticker since `since` (default: 5 years back). */
export async function fetchSplits(ticker: string, since?: Date): Promise<SplitEvent[]> {
  const symbol = normalizeTicker(ticker)
  const from = since ?? new Date(Date.now() - 5 * 365 * 24 * 3_600_000)
  try {
    const raw = await withRetry(() =>
      yf.chart(symbol, { period1: from, interval: '1d', events: 'split' },
               { validateResult: false })) as { events?: { splits?: RawSplit[] } }
    return mapSplits(raw.events?.splits)
  } catch (err) {
    console.error(`[market] splits ${symbol}:`, err instanceof Error ? err.message : err)
    return []
  }
}

// ── OWN-HISTORY MULTIPLES (annual) ──

export interface AnnualMultiples {
  period_end: string
  price: number | null
  net_income: number | null
  equity: number | null
  revenue: number | null
  ebitda: number | null
  net_debt: number | null
  shares: number | null
  pe: number | null
  pb: number | null
  ps: number | null
  ev_ebitda: number | null
}

const pos = (v: number | null): number | null => (v != null && v > 0 ? v : null)
const ratio = (num: number | null, den: number | null): number | null => (num != null && pos(den) ? num / den! : null)

/**
 * Pure: yearly multiples at the fiscal-year-end price, all in IDR. `fx` converts
 * the financial currency (1 for IDR reporters).
 * ponytail: uses today's fx for every year — historical rates aren't stored; a
 * USD reporter's older multiples drift with USD/IDR (~±10% over 4 years).
 */
export function computeAnnualMultiples(
  annuals: Array<Record<string, unknown>>,
  closes: Array<{ date: string; close: number }>,
  fx: number,
): AnnualMultiples[] {
  const out: AnnualMultiples[] = []
  for (const a of annuals) {
    const d = a.date instanceof Date ? a.date.toISOString().slice(0, 10) : typeof a.date === 'string' ? a.date.slice(0, 10) : null
    if (!d) continue
    const conv = (v: number | null) => (v == null ? null : v * fx)
    const netIncome = conv(n(a.netIncomeCommonStockholders) ?? n(a.netIncome))
    const equity = conv(n(a.commonStockEquity) ?? n(a.stockholdersEquity))
    const revenue = conv(n(a.totalRevenue))
    const ebitda = conv(n(a.EBITDA) ?? n(a.normalizedEBITDA))
    const debt = n(a.totalDebt)
    const cash = n(a.cashAndCashEquivalents)
    const netDebt = debt == null ? null : conv(debt - (cash ?? 0))
    const shares = n(a.ordinarySharesNumber) ?? n(a.shareIssued)
    if (netIncome == null && equity == null && revenue == null) continue   // empty placeholder year
    const price = [...closes].reverse().find((c) => c.date <= d)?.close ?? null
    const mcap = price != null && shares != null ? price * shares : null
    out.push({
      period_end: d, price, net_income: netIncome, equity, revenue, ebitda, net_debt: netDebt, shares,
      pe: ratio(mcap, netIncome),
      pb: ratio(mcap, equity),
      ps: ratio(mcap, revenue),
      ev_ebitda: mcap != null ? ratio(mcap + (netDebt ?? 0), ebitda) : null,
    })
  }
  return out.sort((x, y) => y.period_end.localeCompare(x.period_end))
}

/** Last ~5 fiscal years of multiples for a ticker; [] on any failure. */
export async function fetchAnnualMultiples(ticker: string): Promise<AnnualMultiples[]> {
  const symbol = normalizeTicker(ticker)
  try {
    const since = new Date(Date.now() - 6 * 365 * 86_400_000)
    const [annuals, chart, summary] = await Promise.all([
      withRetry(() => yf.fundamentalsTimeSeries(symbol, { period1: since, type: 'annual', module: 'all' }, { validateResult: false })),
      withRetry(() => yf.chart(symbol, { period1: since, interval: '1wk' })),
      withRetry(() => yf.quoteSummary(symbol, { modules: ['financialData', 'summaryDetail'] }, { validateResult: false })),
    ])
    const fin = s((summary as RawSummary).financialData?.financialCurrency)
    const quote = s((summary as RawSummary).summaryDetail?.currency)
    let fx = 1
    if (fin && quote && fin !== quote) {
      const rate = quote === 'IDR' ? (await fxRatesToIdr()).get(fin) : undefined
      if (!rate) return []   // cannot convert: no history rather than wrong history
      fx = rate
    }
    const closes = (chart.quotes ?? [])
      .filter((q) => q.close != null)
      .map((q) => ({ date: q.date.toISOString().slice(0, 10), close: q.close as number }))
    return computeAnnualMultiples(annuals as unknown as Array<Record<string, unknown>>, closes, fx)
  } catch (err) {
    console.error(`[market] annual multiples ${symbol}:`, err instanceof Error ? err.message : err)
    return []
  }
}

/** Market caps (IDR) for many tickers in a few batched quote calls. Missing → absent. */
export async function fetchMarketCaps(tickers: string[]): Promise<Map<string, number>> {
  const caps = new Map<string, number>()
  const symbols = [...new Set(tickers.map(normalizeTicker))]
  for (let i = 0; i < symbols.length; i += 40) {
    try {
      const rows = await withRetry(() => yf.quote(symbols.slice(i, i + 40)), 2, 500) as unknown as Array<{ symbol?: string; marketCap?: number }>
      for (const r of rows) if (r.symbol && r.marketCap) caps.set(r.symbol, r.marketCap)
    } catch (err) {
      console.error('[market] market caps batch:', err instanceof Error ? err.message : err)
    }
  }
  return caps
}
