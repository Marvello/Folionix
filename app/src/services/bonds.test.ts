import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BondHoldingRow } from '../../../lib/types'

vi.mock('../db/db', () => ({
  getBondHoldings: vi.fn(), upsertBondCouponSchedule: vi.fn(), getBondScheduleForDate: vi.fn(),
  getBondCouponScheduleDates: vi.fn(async () => []), getBondCouponPaymentRows: vi.fn(async () => []),
}))
vi.mock('../providers/ksei', () => ({ fetchCouponSchedule: vi.fn() }))
vi.mock('../telegram/client', () => ({ sendTelegram: vi.fn(async () => true) }))

import * as db from '../db/db'
import { fetchCouponSchedule } from '../providers/ksei'
import { sendTelegram } from '../telegram/client'
import { listBondHoldings, sendCouponReminders, syncBondCouponSchedules } from './bonds'

const holding = (over: Partial<BondHoldingRow> = {}): BondHoldingRow => ({
  id: 1, series_code: 'ORI026', series_type: 'ORI', principal: 100_000_000, coupon_rate: 6,
  maturity_date: '2027-01-21', notes: null, active: true, purchased_at: '2026-01-01', ...over,
})
const dueRow = (id: number) => ({ bond_holding_id: id, series_code: 'X', distribution_date: '2026-12-22', status: null })

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ now: new Date('2026-12-21T01:00:00Z') })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('listBondHoldings', () => {
  it('nets annual coupon income of tax and never reports negative days', async () => {
    vi.mocked(db.getBondHoldings).mockResolvedValue([holding(), holding({ maturity_date: '2026-01-01' })])
    const [open, matured] = await listBondHoldings()
    expect(open.annualCouponIncome).toBeCloseTo(5_400_000)
    expect(open.daysToMaturity).toBe(31)
    expect(matured.daysToMaturity).toBe(0)
  })
})

describe('syncBondCouponSchedules', () => {
  it('keeps going after one series fails and skips empty schedules', async () => {
    vi.mocked(db.getBondHoldings).mockResolvedValue([
      holding({ id: 1, series_code: 'A' }), holding({ id: 2, series_code: 'B' }), holding({ id: 3, series_code: 'C' }),
    ])
    const schedule = [{ payment_date: '2027-01-15', status: null }] as unknown as Awaited<ReturnType<typeof fetchCouponSchedule>>
    vi.mocked(fetchCouponSchedule).mockRejectedValueOnce(new Error('KSEI down')).mockResolvedValueOnce([]).mockResolvedValueOnce(schedule)
    await syncBondCouponSchedules()
    expect(db.upsertBondCouponSchedule).toHaveBeenCalledExactlyOnceWith(3, 'C', schedule)
  })
})

describe('sendCouponReminders', () => {
  it("asks for tomorrow's WIB date, also when UTC is a day behind", async () => {
    vi.setSystemTime(new Date('2026-12-20T18:00:00Z'))   // 01:00 WIB on the 21st
    vi.mocked(db.getBondScheduleForDate).mockResolvedValue([])
    await sendCouponReminders()
    expect(db.getBondScheduleForDate).toHaveBeenCalledWith('2026-12-22')
    expect(sendTelegram).not.toHaveBeenCalled()
  })

  it('sums holdings per series, preferring the last recorded payout over the rate estimate', async () => {
    vi.mocked(db.getBondScheduleForDate).mockResolvedValue([dueRow(1), dueRow(2)])
    vi.mocked(db.getBondHoldings).mockResolvedValue([holding({ id: 1 }), holding({ id: 2 })])
    vi.mocked(db.getBondCouponPaymentRows).mockResolvedValue([{ bond_holding_id: 1, paid_at: '2026-11-22', amount: 500_000 }])
    await sendCouponReminders()
    const msg = vi.mocked(sendTelegram).mock.calls[0][0]
    expect(msg).toContain('ORI026')
    expect(msg).toContain('(2 holdings)')
    expect(msg).toContain('950.000')   // 500.000 recorded + 100jt × 6% / 12 × 90%
  })

  it('stays silent for inactive holdings and ones bought after the distribution date', async () => {
    vi.mocked(db.getBondScheduleForDate).mockResolvedValue([dueRow(1), dueRow(2)])
    vi.mocked(db.getBondHoldings).mockResolvedValue([holding({ id: 1, active: false }), holding({ id: 2, purchased_at: '2026-12-23' })])
    await sendCouponReminders()
    expect(sendTelegram).not.toHaveBeenCalled()
  })
})
