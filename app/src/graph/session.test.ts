// app/src/graph/session.test.ts
import { describe, it, expect, vi } from 'vitest'
import { detectSession } from './session'

describe('detectSession', () => {
  // toWib: create a Date representing a given WIB hour:minute on a weekday (Tuesday)
  // WIB = UTC+7, so WIB hour h = UTC hour (h - 7)
  const toWib = (h: number, m = 0) => {
    // Use a fixed Tuesday in UTC: 2024-01-02 is a Tuesday
    const d = new Date('2024-01-02T00:00:00Z')
    // Set UTC hours to (h - 7) to get WIB hour h
    d.setUTCHours(h - 7, m, 0, 0)
    return d
  }

  it('CLOSED before 8:45', () => expect(detectSession(toWib(8, 0))).toBe('CLOSED'))
  it('PRE_MARKET 8:45-9:00', () => expect(detectSession(toWib(8, 47))).toBe('PRE_MARKET'))
  it('SESSION_1 9:00-11:30', () => expect(detectSession(toWib(10, 0))).toBe('SESSION_1'))
  it('LUNCH 11:30-13:30', () => expect(detectSession(toWib(12, 0))).toBe('LUNCH'))
  it('SESSION_2 13:30-15:00', () => expect(detectSession(toWib(14, 0))).toBe('SESSION_2'))
  it('AFTER_HOURS 15:00-15:30', () => expect(detectSession(toWib(15, 15))).toBe('AFTER_HOURS'))
  it('CLOSED after 15:30', () => expect(detectSession(toWib(16, 0))).toBe('CLOSED'))
})

describe('tradingSession', () => {
  // Fresh module per test: the confirmed-open cache is module state
  const load = async () => { vi.resetModules(); return (await import('./session')).tradingSession }
  const at = (iso: string) => new Date(iso)
  // 2026-12-24 10:00 WIB (Thursday, IDX holiday); last IHSG trade 2026-12-23 16:00 WIB
  const holiday = at('2026-12-24T03:00:00Z')
  const lastTrade = at('2026-12-23T09:00:04Z')

  it('CLOSED on a weekday holiday (IHSG last traded yesterday)', async () => {
    const ts = await load()
    expect(await ts(async () => lastTrade, holiday)).toBe('CLOSED')
  })

  it('open once IHSG traded today, and caches it for the day', async () => {
    const ts = await load()
    const fetcher = vi.fn(async () => at('2026-12-23T02:55:00Z'))  // 09:55 WIB
    const now = at('2026-12-23T03:00:00Z')  // 10:00 WIB
    expect(await ts(fetcher, now)).toBe('SESSION_1')
    expect(await ts(fetcher, at('2026-12-23T07:00:00Z'))).toBe('SESSION_2')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('CLOSED all day on a listed holiday, without asking the provider', async () => {
    const ts = await load()
    process.env.MARKET_HOLIDAYS = '2027-01-01,2026-12-24'
    const fetcher = vi.fn(async () => null)
    try {
      expect(await ts(fetcher, holiday)).toBe('CLOSED')
      expect(await ts(fetcher, at('2026-12-24T01:50:00Z'))).toBe('CLOSED')  // 08:50 WIB pre-market too
      expect(fetcher).not.toHaveBeenCalled()
    } finally {
      delete process.env.MARKET_HOLIDAYS
    }
  })

  it('fails open when the provider is down', async () => {
    const ts = await load()
    expect(await ts(async () => null, holiday)).toBe('SESSION_1')
  })

  it('does not ask the provider outside sessions', async () => {
    const ts = await load()
    const fetcher = vi.fn(async () => lastTrade)
    expect(await ts(fetcher, at('2026-12-24T01:50:00Z'))).toBe('PRE_MARKET')  // 08:50 WIB
    expect(await ts(fetcher, at('2026-12-26T03:00:00Z'))).toBe('CLOSED')      // Saturday
    expect(fetcher).not.toHaveBeenCalled()
  })
})
