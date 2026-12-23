import { describe, it, expect } from 'vitest'
import { record, isDown, wibDay, DOWN_MIN_FAILURES, type DayHealth } from './analysisHealth'

const at = (iso: string) => new Date(iso)

describe('analysisHealth', () => {
  it('uses the WIB day', () => {
    expect(wibDay(at('2026-12-22T17:30:00Z'))).toBe('2026-12-23') // 00:30 WIB
  })

  it('is down only after enough failures with no success', () => {
    let h: DayHealth | null = null
    for (let i = 0; i < DOWN_MIN_FAILURES - 1; i++) h = record(h, at('2026-12-23T03:00:00Z'), false, 'ECONNREFUSED')
    expect(isDown(h)).toBe(false)
    h = record(h, at('2026-12-23T03:00:00Z'), false, 'ECONNREFUSED')
    expect(isDown(h)).toBe(true)
    expect(h.lastError).toBe('ECONNREFUSED')
    expect(isDown(record(h, at('2026-12-23T04:00:00Z'), true))).toBe(false)
  })

  it('resets on a new WIB day', () => {
    let h: DayHealth | null = null
    for (let i = 0; i < DOWN_MIN_FAILURES; i++) h = record(h, at('2026-12-23T03:00:00Z'), false)
    h = record(h, at('2026-12-24T03:00:00Z'), false)
    expect(h).toMatchObject({ day: '2026-12-24', failed: 1, ok: 0 })
    expect(isDown(h)).toBe(false)
  })
})
