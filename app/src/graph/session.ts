// app/src/graph/session.ts
import type { Session } from './state'
import { parseHolidays } from '../../../lib/settings'

const WIB_OFFSET = 7 * 60  // minutes

function toWibMinutes(date: Date): number {
  const utcMinutes = date.getUTCHours() * 60 + date.getUTCMinutes()
  return (utcMinutes + WIB_OFFSET) % (24 * 60)
}

function toWibDay(date: Date): number {
  // Compute day of week in WIB
  // We need to account for day rollover when adding WIB offset
  const utcMinutes = date.getUTCHours() * 60 + date.getUTCMinutes()
  const wibMinutesRaw = utcMinutes + WIB_OFFSET
  const utcDay = date.getUTCDay()
  if (wibMinutesRaw >= 24 * 60) {
    return (utcDay + 1) % 7
  }
  return utcDay
}

export function detectSession(now: Date = new Date()): Session {
  const day = toWibDay(now)
  if (day === 0 || day === 6) return 'CLOSED'  // weekend

  const minutes = toWibMinutes(now)
  const hhmm = (h: number, m = 0) => h * 60 + m

  if (minutes < hhmm(8, 45))  return 'CLOSED'
  if (minutes < hhmm(9, 0))   return 'PRE_MARKET'
  if (minutes < hhmm(11, 30)) return 'SESSION_1'
  if (minutes < hhmm(13, 30)) return 'LUNCH'
  if (minutes < hhmm(15, 0))  return 'SESSION_2'
  if (minutes < hhmm(15, 30)) return 'AFTER_HOURS'
  return 'CLOSED'
}

export function isMarketActive(session: Session): boolean {
  return session === 'SESSION_1' || session === 'SESSION_2'
}

// ── HOLIDAYS ──
// The clock alone treats IDX holidays as trading days, and yahoo keeps serving the
// last session's quote (day change, volume) — stale MAJOR signals then re-fire all
// day (2026-12-24/25). Dates in MARKET_HOLIDAYS (runtime setting) are CLOSED all
// day; any other weekday session counts as open only once IHSG has traded today,
// which catches holidays nobody listed.

const wibDate = (d: Date) => new Date(d.getTime() + WIB_OFFSET * 60_000).toISOString().slice(0, 10)
let confirmedOpenDay: string | null = null

/** detectSession, but CLOSED on a listed holiday or a weekday where IHSG has not traded yet. */
export async function tradingSession(
  lastTradeAt: () => Promise<Date | null>,
  now: Date = new Date(),
): Promise<Session> {
  const session = detectSession(now)
  const today = wibDate(now)
  // Read per call: app_settings edits land in process.env every 60s
  if (parseHolidays(process.env.MARKET_HOLIDAYS).has(today)) return 'CLOSED'
  // PRE_MARKET can't be confirmed yet (no trade before 09:00) and isn't an active session
  if (session === 'CLOSED' || session === 'PRE_MARKET') return session
  if (confirmedOpenDay === today) return session
  const last = await lastTradeAt()
  if (last == null) return session  // provider down: fail open, a missed trading day costs more
  if (wibDate(last) !== today) return 'CLOSED'  // holiday, or the first trade has not printed yet
  confirmedOpenDay = today
  return session
}
