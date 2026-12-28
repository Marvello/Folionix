// app/src/graph/runner.ts
import 'dotenv/config'
import { runCycle } from './orchestrator'
import { tradingSession, isMarketActive } from './session'
import { ASSET_CHECK_HOUR_WIB, bondRegCheckHoursWib, scheduledJobs, wibDate } from './schedule'
import { runPortfolioPipeline } from '../services/portfolio'
import { fetchLastTradeAt } from '../providers/market'
import { claimPendingRefresh, claimScheduledRun, hasPendingRefresh, pruneHistory, releaseScheduledRun } from '../db/db'
import { syncBondCouponSchedules, sendCouponReminders, checkNewBondRegistrations } from '../services/bonds'
import { syncDividendSchedules, sendDividendReminders } from '../services/dividends'
import { refreshForexRates } from '../services/forex'
import { refreshGoldPrices } from '../services/gold'
import { refreshFundNavs, refreshFundHoldings } from '../services/funds'
import { refreshFundamentals } from '../services/fundamentals'
import { computeValuations, refreshPeers } from '../services/peers'
import { runWeekReview } from '../services/weekReview'
import type { OrchestratorState } from './state'
import { runPendingMigrations } from '../db/migrate'
import { startSettingsSync } from '../config/settings'
import { beat } from '../utils/heartbeat'

/** Positive minutes from env, else the default — "" or "5m" must not become a ~1ms busy loop. */
function envMinutes(name: string, def: number): number {
  const v = Number(process.env[name])
  if (process.env[name] != null && !(Number.isFinite(v) && v > 0)) {
    console.warn(`[runner] ${name}="${process.env[name]}" is not a positive number, using ${def}`)
  }
  return (Number.isFinite(v) && v > 0 ? v : def) * 60_000
}

const ACTIVE_INTERVAL_MS  = envMinutes('GRAPH_ACTIVE_INTERVAL', 5)
const IDLE_INTERVAL_MS    = envMinutes('GRAPH_IDLE_INTERVAL', 30)
// Gold moves intraday and its venue quotes are not tied to the IDX close, so it
// runs on its own clock rather than riding the daily fund sweep.
const goldIntervalMs = (): number => (Number(process.env.GOLD_REFRESH_HOURS) > 0 ? Number(process.env.GOLD_REFRESH_HOURS) : 3) * 3_600_000
// History retention is a data-deletion policy, so it is opt-in: unset = keep everything.
const RETENTION_DAYS = Number(process.env.RETENTION_DAYS) > 0 ? Number(process.env.RETENTION_DAYS) : 0
const REFRESH_POLL_MS = 30_000  // how often an idle runner checks for dashboard refresh requests

let running = true
let wake = () => {}

// Sleep that SIGTERM cuts short, so shutdown doesn't wait out a 30-minute idle interval.
function sleep(ms: number): Promise<void> {
  return new Promise(r => {
    const t = setTimeout(r, ms)
    wake = () => { clearTimeout(t); r() }
  })
}

process.on('SIGTERM', () => {
  console.log('[runner] SIGTERM received — shutting down after current cycle')
  running = false
  wake()
})

async function runBondDailyChecks(): Promise<void> {
  try {
    console.log('[runner] syncing bond coupon schedules...')
    await syncBondCouponSchedules()
  } catch (err) {
    console.error('[runner] bond sync error:', err)
  }
  try {
    console.log('[runner] checking coupon reminders (H-1)...')
    await sendCouponReminders()
  } catch (err) {
    console.error('[runner] coupon reminder error:', err)
  }
}

async function runDividendDailyChecks(): Promise<void> {
  try {
    console.log('[runner] syncing dividend schedules...')
    await syncDividendSchedules()
  } catch (err) {
    console.error('[runner] dividend sync error:', err)
  }
  try {
    console.log('[runner] checking dividend reminders...')
    await sendDividendReminders()
  } catch (err) {
    console.error('[runner] dividend reminder error:', err)
  }
}

async function runForexDailyRefresh(): Promise<void> {
  try {
    console.log('[runner] refreshing forex rates...')
    await refreshForexRates()
  } catch (err) {
    console.error('[runner] forex refresh error:', err)
  }
}

async function runAssetDailyRefresh(): Promise<void> {
  console.log(`[runner] daily fund refresh starting (due ${ASSET_CHECK_HOUR_WIB}:00 WIB)`)
  try {
    console.log('[runner] refreshing fund NAVs...')
    await refreshFundNavs()
    await refreshFundHoldings()
  } catch (err) {
    console.error('[runner] fund refresh error:', err)
  }
  console.log('[runner] daily fund refresh done')
}

async function runGoldRefresh(reason: string): Promise<void> {
  try {
    console.log(`[runner] refreshing gold prices (${reason})...`)
    await refreshGoldPrices()
  } catch (err) {
    console.error('[runner] gold refresh error:', err)
  }
}

async function main(): Promise<void> {
  beat()
  await runPendingMigrations()
  await startSettingsSync()
  console.log(`[runner] starting orchestrator (build ${process.env.GIT_COMMIT?.slice(0, 8) ?? 'dev'})`)

  let state: OrchestratorState = {
    current_session: 'CLOSED',
    last_session: null,
    last_check: new Date().toISOString(),
    last_scheduled: null,
    signals: [],
    signal_cooldowns: {},
    pending_batch: [],
    last_run: null,
  }

  // Daily latches: an in-memory fast path, backed by a durable claim in
  // scheduled_runs so a restart (deploy, OOM) never re-runs a job for the day.
  const latched = new Map<string, string>()
  async function due(job: string, key: string): Promise<boolean> {
    if (latched.get(job) === key) return false
    latched.set(job, key)
    try {
      return await claimScheduledRun(job, key)
    } catch (err) {
      latched.delete(job)   // DB unavailable: retry the claim next cycle
      console.error(`[runner] claim ${job} failed:`, err)
      return false
    }
  }
  let lastGoldRefreshMs = 0

  while (running) {
    beat()
    const now = new Date()
    const jobs = scheduledJobs(now, { retention: RETENTION_DAYS > 0 })
    const claim = async (job: string): Promise<boolean> => {
      const key = jobs.get(job)
      return key !== undefined && await due(job, key)
    }

    // Daily portfolio baseline analysis — first active-session cycle of each
    // market day (~09:00 WIB, live prices). Keeps every held position analyzed
    // at least once per trading day; silent: Telegram alerts
    // are reserved for spike signals.
    if (isMarketActive(await tradingSession(() => fetchLastTradeAt(), now)) && await due('portfolio-baseline', wibDate(now))) {
      try {
        console.log('[runner] running daily portfolio baseline analysis (silent)...')
        await runPortfolioPipeline(undefined, 'FULL', 'silent')
      } catch (err) {
        console.error('[runner] portfolio baseline error:', err)
      }
    }

    // Daily bond schedule sync
    if (await claim('bonds')) {
      await runBondDailyChecks()
    }

    // Daily dividend schedule sync + reminders
    if (await claim('dividends')) {
      await runDividendDailyChecks()
    }

    // New-bond registration check — once per slot per day (09:00 + 15:00 WIB).
    for (const slot of bondRegCheckHoursWib()) {
      if (await claim(`bond-reg-${slot}`)) {
        try {
          console.log(`[runner] checking new bond registrations (slot ${slot}:00 WIB)...`)
          await checkNewBondRegistrations()
        } catch (err) {
          console.error('[runner] bond registration check error:', err)
        }
      }
    }

    // Daily forex rate refresh
    if (await claim('forex')) {
      await runForexDailyRefresh()
    }

    // Weekly review — Saturday >= 09:00 WIB, once per date
    if (await claim('week-review')) {
      try {
        console.log('[runner] generating weekly review...')
        await runWeekReview()
      } catch (err) {
        console.error('[runner] weekly review error:', err)
      }
    }

    // Gold on its own cadence: every GOLD_REFRESH_HOURS, independent of the WIB
    // clock, so a restart refreshes immediately and gaps stay bounded.
    const goldMs = goldIntervalMs()
    if (Date.now() - lastGoldRefreshMs >= goldMs) {
      lastGoldRefreshMs = Date.now()
      await runGoldRefresh(`every ${goldMs / 3_600_000}h`)
    }

    // Daily fund NAV refresh (>= so a cycle landing after 17:00 still runs it)
    if (await claim('fund-navs')) {
      await runAssetDailyRefresh()
    }

    // Daily fundamentals sweep (>= so a cycle landing after 18:00 still runs it)
    if (await claim('fundamentals')) {
      try {
        console.log('[runner] refreshing fundamentals...')
        const rs = await refreshFundamentals()
        const ok = rs.filter((r) => !r.error).length
        console.log(`[runner] fundamentals refreshed ${ok}/${rs.length}`)
        // Fresh key stats → recompute every holding's 3-way peer valuation.
        console.log(`[runner] valuations computed: ${await computeValuations()}`)
      } catch (err) {
        console.error('[runner] fundamentals refresh error:', err)
      }
    }

    // Weekly peer refresh (IDX classification → peer groups → watchlist `peer` rows →
    // own-history multiples → valuations). Evening, after the 18:00 fundamentals sweep;
    // claimed once per ISO week (key = that week's Monday, WIB).
    if (await claim('peer-refresh')) {
      try {
        console.log('[runner] peer refresh:', await refreshPeers())
      } catch (err) {
        console.error('[runner] peer refresh error:', err)
        // Weekly job: a one-off IDX failure would otherwise leave name/sector/peers stale for a week.
        latched.delete('peer-refresh')
        await releaseScheduledRun('peer-refresh', jobs.get('peer-refresh')!).catch((e: unknown) => console.error('[runner] release peer-refresh failed:', e))
      }
    }

    // Nightly history thinning (opt-in)
    if (await claim('retention')) {
      try {
        console.log(`[runner] pruned history older than ${RETENTION_DAYS}d:`, await pruneHistory(RETENTION_DAYS))
      } catch (err) {
        console.error('[runner] retention error:', err)
      }
    }

    try {
      // Check for manual refresh triggers from DB (one queue, routed by kind)
      const pending = await claimPendingRefresh('stock')
      if (pending) {
        console.log('[runner] claimed pending stock refresh')
      }

      if (await claimPendingRefresh('gold')) {
        console.log('[runner] claimed pending gold refresh')
        lastGoldRefreshMs = Date.now()
        await runGoldRefresh('manual')
      }

      if (await claimPendingRefresh('fund')) {
        console.log('[runner] claimed pending fund refresh')
        try {
          await refreshFundNavs()
          await refreshFundHoldings()
          await refreshForexRates()
        } catch (err) {
          console.error('[runner] fund refresh error:', err)
        }
      }

      state = await runCycle(state)
      console.log(`[runner] cycle done — session: ${state.current_session}, signals: ${state.signals?.length ?? 0}`)
    } catch (err) {
      console.error('[runner] cycle error:', err)
    }

    const isActive = ['SESSION_1', 'SESSION_2'].includes(state.current_session)
    const interval = isActive ? ACTIVE_INTERVAL_MS : IDLE_INTERVAL_MS
    // Sleep in short slices so a refresh pressed on the dashboard is picked up
    // within ~30s instead of after a full (up to 30 min) idle interval.
    const wakeAt = Date.now() + interval
    while (running && Date.now() < wakeAt) {
      beat()
      await sleep(Math.min(REFRESH_POLL_MS, wakeAt - Date.now()))
      if (running && await hasPendingRefresh().catch(() => false)) break
    }
  }

  console.log('[runner] stopped')
}

main().catch((err) => {
  console.error('[runner] fatal:', err)
  process.exit(1)
})
