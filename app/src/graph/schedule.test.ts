import { afterEach, describe, expect, it, vi } from 'vitest'
import { fundamentalsHourWib, scheduledJobs } from './schedule'

/** Due jobs at a WIB wall-clock time. 2026-12-19 is a Saturday, 2026-12-21 a Monday. */
const at = (wib: string, retention = false) => scheduledJobs(new Date(`${wib}+07:00`), { retention })
const names = (wib: string, retention = false) => [...at(wib, retention).keys()]

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

describe('scheduledJobs', () => {
  it('runs nothing at 00:00 WIB, when UTC is still on the previous day', () => {
    expect(names('2026-12-22T00:00:00', true)).toEqual([])
  })

  it('keys early-morning jobs by the WIB date, not the UTC one', () => {
    expect([...at('2026-12-22T02:00:00', true)]).toEqual([['retention', '2026-12-22']])
    expect(names('2026-12-22T02:00:00')).toEqual([])   // retention is opt-in
  })

  it('starts each job exactly on its hour', () => {
    expect(names('2026-12-22T07:59:59')).toEqual([])
    expect(names('2026-12-22T08:00:00')).toEqual(['bonds', 'dividends'])
    expect(names('2026-12-22T09:00:00')).toEqual(['bonds', 'dividends', 'bond-reg-9', 'forex'])
    expect(names('2026-12-22T14:59:59')).not.toContain('bond-reg-15')
    expect(names('2026-12-22T15:00:00')).toContain('bond-reg-15')
    expect(names('2026-12-22T16:59:59')).not.toContain('fund-navs')
    expect(names('2026-12-22T17:00:00')).toContain('fund-navs')
    expect(names('2026-12-22T17:59:59')).not.toContain('fundamentals')
    expect(names('2026-12-22T18:00:00')).toContain('fundamentals')
    expect(names('2026-12-22T18:59:59')).not.toContain('peer-refresh')
    expect(names('2026-12-22T19:00:00')).toContain('peer-refresh')
  })

  it('keeps jobs due for the rest of the WIB day (a late cycle still runs them)', () => {
    expect(at('2026-12-22T23:59:59').get('fund-navs')).toBe('2026-12-22')
  })

  it('runs the week review only on Saturday from 09:00 WIB', () => {
    expect(names('2026-12-19T08:59:59')).not.toContain('week-review')
    expect(at('2026-12-19T09:00:00').get('week-review')).toBe('2026-12-19')
    expect(names('2026-12-18T23:59:59')).not.toContain('week-review')
    expect(names('2026-12-20T09:00:00')).not.toContain('week-review')
  })

  it('keys the peer refresh by the Monday of its ISO week', () => {
    expect(at('2026-12-21T19:00:00').get('peer-refresh')).toBe('2026-12-21')
    expect(at('2026-12-27T19:00:00').get('peer-refresh')).toBe('2026-12-21')   // Sunday
    expect(at('2026-12-28T19:00:00').get('peer-refresh')).toBe('2026-12-28')
    expect(at('2027-01-01T19:00:00').get('peer-refresh')).toBe('2026-12-28')   // across the year
  })

  it('reads the hour settings per call and ignores invalid slots', () => {
    vi.stubEnv('BOND_REG_CHECK_HOURS_WIB', '10, x,24,-1')
    vi.stubEnv('FUNDAMENTALS_HOUR_WIB', '0')
    expect(names('2026-12-22T00:00:00')).toEqual(['fundamentals'])
    expect(names('2026-12-22T10:00:00').filter(j => j.startsWith('bond-reg'))).toEqual(['bond-reg-10'])
  })

  it('falls back to 18:00 when FUNDAMENTALS_HOUR_WIB is not a number', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubEnv('FUNDAMENTALS_HOUR_WIB', 'six')
    expect(fundamentalsHourWib()).toBe(18)
  })
})
