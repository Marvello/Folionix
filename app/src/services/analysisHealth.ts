// app/src/services/analysisHealth.ts
// Per-WIB-day count of analysed vs failed tickers. Analyses failed silently for a
// month (2026-11-24 → 12-23: LLM endpoint gone) — this raises one Telegram alert
// per day when a day has failures and not a single saved analysis.

export const DOWN_MIN_FAILURES = 5

export interface DayHealth { day: string; ok: number; failed: number; lastError: string | null }

/** WIB calendar day (YYYY-MM-DD) of an instant. */
export const wibDay = (at: Date): string => new Date(at.getTime() + 7 * 3_600_000).toISOString().slice(0, 10)

/** Record one outcome, starting a fresh count when the WIB day rolls over. */
export function record(h: DayHealth | null, at: Date, ok: boolean, error?: unknown): DayHealth {
  const day = wibDay(at)
  const cur = h && h.day === day ? h : { day, ok: 0, failed: 0, lastError: null }
  return ok
    ? { ...cur, ok: cur.ok + 1 }
    : { ...cur, failed: cur.failed + 1, lastError: String(error ?? 'unknown error') }
}

/** True when the day looks like a full outage rather than a few bad tickers. */
export const isDown = (h: DayHealth | null): boolean => !!h && h.ok === 0 && h.failed >= DOWN_MIN_FAILURES
