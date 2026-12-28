import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../db/db', () => ({
  loadPortfolio: vi.fn(async () => ({ 'BBCA.JK': { avg_price: 9000, lots: 10, notes: null } })),
  getWatchlist: vi.fn(async () => [
    { ticker: 'BBCA.JK', notes: null, kind: 'user' }, { ticker: 'TLKM.JK', notes: null, kind: 'user' },
  ]),
  saveSnapshot: vi.fn(async () => 7), getLatestSnapshot: vi.fn(), saveAnalysis: vi.fn(async () => 1),
  getLatestAnalysis: vi.fn(async () => null), getLastAlertedAnalysis: vi.fn(async () => null),
  getSnapshotSeries: vi.fn(async () => []), getSnapshotPrice: vi.fn(async () => null),
  getValuation: vi.fn(async () => null), getClassification: vi.fn(async () => null),
  getKeyStats: vi.fn(async () => ({ return_on_equity: 0.213 })), getPeerTickers: vi.fn(async () => []),
  claimScheduledRun: vi.fn(async () => true),
}))
vi.mock('../providers/market', () => ({ fetchStock: vi.fn() }))
vi.mock('./news', () => ({ getNewsSentiment: vi.fn(async () => ''), untrusted: (s: string) => s }))
vi.mock('../telegram/client', () => ({ sendTelegram: vi.fn(async () => true) }))
vi.mock('../ai/llm', async orig => ({ ...await orig<typeof import('../ai/llm')>(), callLlmWithModel: vi.fn() }))

import * as db from '../db/db'
import { callLlmWithModel } from '../ai/llm'
import { fetchStock } from '../providers/market'
import { sendTelegram } from '../telegram/client'
import { runPortfolioPipeline, runPriceRefresh, runWatchlistPipeline } from './portfolio'

type Snap = Awaited<ReturnType<typeof fetchStock>>
type Prev = Awaited<ReturnType<typeof db.getLatestAnalysis>>
const snap = (ticker: string, price: number | null, avg = 0) =>
  ({ ticker, current_price: price, avg_price: avg, lots: avg ? 10 : 0 }) as unknown as Snap
const saved = () => vi.mocked(db.saveAnalysis).mock.calls

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('SEND_TELEGRAM', 'true')
  vi.stubEnv('REC_STABILITY_PCT', '2')
  vi.stubEnv('REC_MAX_AGE_HOURS', '72')
  vi.mocked(fetchStock).mockImplementation(async (t, avg) => snap(t, 9600, avg))
  vi.mocked(callLlmWithModel).mockResolvedValue({ text: 'Fine.\nREKOMENDASI: HOLD', model: 'm' })
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {})
})
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

describe('runPriceRefresh', () => {
  it('adds the IHSG benchmark on a full refresh and never stores a price-less snapshot', async () => {
    vi.mocked(fetchStock).mockImplementation(async t => snap(t, t === 'TLKM.JK' ? null : 100))
    await runPriceRefresh()
    const stored = vi.mocked(db.saveSnapshot).mock.calls.map(c => c[0].ticker)
    expect(stored).toContain('^JKSE')
    expect(stored).not.toContain('TLKM.JK')
  })

  it('accepts plain codes and fetches only those', async () => {
    await runPriceRefresh(['tlkm'])
    expect(vi.mocked(fetchStock).mock.calls.map(c => c[0])).toEqual(['TLKM.JK'])
  })
})

describe('runPortfolioPipeline', () => {
  it('puts stored key stats in the prompt, alerts and saves the verdict', async () => {
    await runPortfolioPipeline()
    expect(vi.mocked(callLlmWithModel).mock.calls[0][0]).toContain('ROE: 21.3%')
    expect(sendTelegram).toHaveBeenCalledTimes(1)
    expect(saved()).toHaveLength(1)
    expect(saved()[0].slice(0, 3)).toEqual([7, 'BBCA.JK', 'm'])
    expect(saved()[0].slice(5)).toEqual(['HOLD', true, false])
  })

  it('stores but does not alert in silent mode, or when the verdict is unreadable', async () => {
    await runPortfolioPipeline(undefined, 'FULL', 'silent')
    vi.mocked(callLlmWithModel).mockResolvedValue({ text: 'no verdict line', model: 'm' })
    await runPortfolioPipeline()
    expect(saved().map(c => c.slice(5, 7))).toEqual([['HOLD', false], ['UNKNOWN', false]])
    expect(sendTelegram).not.toHaveBeenCalled()
  })

  it('records a failed delivery as not sent', async () => {
    vi.mocked(sendTelegram).mockResolvedValueOnce(false)
    await runPortfolioPipeline()
    expect(saved()[0][6]).toBe(false)
  })

  it('skips the LLM while the price sits still and the last call is fresh', async () => {
    vi.mocked(db.getLatestAnalysis).mockResolvedValueOnce({ snapshot_id: 3, analysed_at: new Date().toISOString() } as unknown as Prev)
    vi.mocked(db.getSnapshotPrice).mockResolvedValueOnce(9590)
    await runPortfolioPipeline()
    expect(callLlmWithModel).not.toHaveBeenCalled()
  })

  it('analyzes an explicit watchlist ticker as watch-only', async () => {
    await runPortfolioPipeline(['TLKM'])
    expect(vi.mocked(fetchStock).mock.calls.map(c => c.slice(0, 3))).toEqual([['TLKM.JK', 0, 0]])
  })
})

describe('runWatchlistPipeline', () => {
  it('leaves held tickers to the portfolio pipeline', async () => {
    await runWatchlistPipeline()
    expect(saved().map(c => c[1])).toEqual(['TLKM.JK'])
  })
})
