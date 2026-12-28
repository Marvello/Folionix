// app/src/graph/schedule.ts
// Which clock-driven runner jobs are due at a given moment. Pure: the runner claims each
// job's key in scheduled_runs, so a job listed on every later cycle still runs only once.

const BOND_CHECK_HOUR_WIB = 8      // coupon schedule sync + reminders
const DIVIDEND_CHECK_HOUR_WIB = 8  // dividend sync + reminders
const FOREX_CHECK_HOUR_WIB = 9     // market open
export const ASSET_CHECK_HOUR_WIB = 17 // fund NAVs are final after close
const WEEK_REVIEW_HOUR_WIB = 9     // Saturday, after the market week closes
const WEEK_REVIEW_DAY_WIB = 6      // Saturday in WIB
const RETENTION_HOUR_WIB = 2
const PEERS_HOUR_WIB = 19          // after the 18:00 fundamentals sweep

// New-bond registration check — twice daily (default 09:00 + 15:00 WIB). Each
// slot gets its own per-date latch so both fire; dedup by ref no makes a second
// pass safe (it only alerts registrations posted since the first).
// Read per cycle (not at boot) so /settings edits apply without a restart.
export const bondRegCheckHoursWib = (): number[] => (process.env.BOND_REG_CHECK_HOURS_WIB ?? '9,15')
  .split(',').map((h) => Number(h.trim())).filter((h) => Number.isInteger(h) && h >= 0 && h <= 23)

// Fundamentals sweep at 18:00 WIB: after the 17:00 fund NAV run, so the two
// daily jobs do not collide on the same cycle. A non-numeric override would
// otherwise become NaN and disable the sweep silently and permanently, so fall
// back loudly. Note 0 is a valid hour, which is why this is a finite check and
// not a falsy check.
export function fundamentalsHourWib(): number {
  const raw = Number(process.env.FUNDAMENTALS_HOUR_WIB ?? 18)
  if (Number.isFinite(raw)) return Math.min(23, Math.max(0, raw))
  console.warn(`[runner] FUNDAMENTALS_HOUR_WIB="${process.env.FUNDAMENTALS_HOUR_WIB}" is not a number, using 18`)
  return 18
}

/** WIB calendar date (YYYY-MM-DD) — the claim key of every daily job. */
export function wibDate(now: Date): string {
  return new Date(now.getTime() + 7 * 3_600_000).toISOString().slice(0, 10)
}

/** Due jobs → claim key (WIB date; for the weekly peer refresh, that ISO week's Monday). */
export function scheduledJobs(now: Date, opts: { retention: boolean }): Map<string, string> {
  // Shift into WIB once and read hour, weekday and date off it: the UTC date is a
  // day behind between 00:00 and 07:00 WIB, which would double-run or skip jobs.
  const wib = new Date(now.getTime() + 7 * 3_600_000)
  const hour = wib.getUTCHours()
  const today = wibDate(now)
  const jobs = new Map<string, string>()

  // >= so a cycle landing after the hour still runs the job.
  if (hour >= BOND_CHECK_HOUR_WIB) jobs.set('bonds', today)
  if (hour >= DIVIDEND_CHECK_HOUR_WIB) jobs.set('dividends', today)
  for (const slot of bondRegCheckHoursWib()) if (hour >= slot) jobs.set(`bond-reg-${slot}`, today)
  if (hour >= FOREX_CHECK_HOUR_WIB) jobs.set('forex', today)
  if (wib.getUTCDay() === WEEK_REVIEW_DAY_WIB && hour >= WEEK_REVIEW_HOUR_WIB) jobs.set('week-review', today)
  if (hour >= ASSET_CHECK_HOUR_WIB) jobs.set('fund-navs', today)
  if (hour >= fundamentalsHourWib()) jobs.set('fundamentals', today)
  if (hour >= PEERS_HOUR_WIB) {
    jobs.set('peer-refresh', wibDate(new Date(now.getTime() - ((wib.getUTCDay() + 6) % 7) * 86_400_000)))
  }
  if (opts.retention && hour >= RETENTION_HOUR_WIB) jobs.set('retention', today)
  return jobs
}
