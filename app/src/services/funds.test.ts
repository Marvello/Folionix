import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FundPurchaseRow } from '../../../lib/types'

vi.mock('../db/db', () => ({
  upsertFundCatalog: vi.fn(), saveFundSnapshot: vi.fn(), getFundPurchases: vi.fn(),
  getHeldFundSlugs: vi.fn(), replaceFundHoldings: vi.fn(), getLatestFundNavs: vi.fn(),
}))
vi.mock('../providers/cermati', () => ({ fetchFundNavs: vi.fn(), fetchFundHoldings: vi.fn() }))

import * as db from '../db/db'
import { fetchFundHoldings, fetchFundNavs } from '../providers/cermati'
import { listFundHoldings, refreshFundHoldings, refreshFundNavs } from './funds'

const lot = (over: Partial<FundPurchaseRow>): FundPurchaseRow => ({
  fund_code: 'F1', fund_name: 'Fund One', units: 100, buy_nav_per_unit: 1000, notes: null,
  purchased_at: '2026-01-01', active: true, side: 'BUY', ...over,
})
type Navs = Awaited<ReturnType<typeof db.getLatestFundNavs>>
type Fetched = Awaited<ReturnType<typeof fetchFundNavs>>
type Composition = Awaited<ReturnType<typeof fetchFundHoldings>>

beforeEach(() => { vi.clearAllMocks() })

describe('refreshFundNavs', () => {
  it('catalogs every fund but snapshots only those with a NAV date', async () => {
    vi.mocked(fetchFundNavs).mockResolvedValue([
      { fund_code: 'F1', fund_name: 'One', nav: 1100, nav_at: '2026-12-21' },
      { fund_code: 'F2', fund_name: 'Two', nav: 900, nav_at: null },
    ] as unknown as Fetched)
    await refreshFundNavs()
    expect(vi.mocked(db.upsertFundCatalog).mock.calls[0][0]).toHaveLength(2)
    expect(vi.mocked(db.saveFundSnapshot).mock.calls.map(c => c[0])).toEqual(['F1'])
  })
})

describe('refreshFundHoldings', () => {
  it('leaves the stored composition alone when the provider lists none', async () => {
    vi.mocked(db.getHeldFundSlugs).mockResolvedValue([{ fund_code: 'F1', slug: 'one' }, { fund_code: 'F2', slug: 'two' }])
    vi.mocked(fetchFundHoldings).mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ label: 'BBCA', ticker: 'BBCA.JK', percentage: 8, as_of: '2026-11-30' }] as unknown as Composition)
    await refreshFundHoldings()
    expect(db.replaceFundHoldings).toHaveBeenCalledExactlyOnceWith('F2', [
      { fund_code: 'F2', label: 'BBCA', ticker: 'BBCA.JK', percentage: 8, as_of: '2026-11-30' },
    ])
  })
})

describe('listFundHoldings', () => {
  it('folds newest-first rows in date order and values net units at the latest NAV', async () => {
    vi.mocked(db.getFundPurchases).mockResolvedValue([
      lot({ id: 2, side: 'SELL', units: 40, buy_nav_per_unit: 1200, purchased_at: '2026-06-01' }),
      lot({ id: 1 }),
    ])
    vi.mocked(db.getLatestFundNavs).mockResolvedValue([{ fund_code: 'F1', nav: 1500 }] as unknown as Navs)
    const [h] = await listFundHoldings()
    expect(h).toMatchObject({ units: 60, avgBuyNav: 1000, cost: 60_000, currentValue: 90_000, unrealizedPnl: 30_000, realizedPnl: 8_000 })
    expect(h.unrealizedPnlPct).toBeCloseTo(50)
  })

  it('reports unknown value, not zero, when a fund has no NAV', async () => {
    vi.mocked(db.getFundPurchases).mockResolvedValue([lot({ id: 1 })])
    vi.mocked(db.getLatestFundNavs).mockResolvedValue([])
    expect((await listFundHoldings())[0]).toMatchObject({ currentNav: null, currentValue: null, unrealizedPnl: null })
  })
})
