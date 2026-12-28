import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AnalysisJobRow } from '../../../lib/types'

vi.mock('../db/db', () => ({
  enqueueAnalysisJobs: vi.fn(async () => true), hasActiveRun: vi.fn(async () => false),
  loadPortfolio: vi.fn(async () => ({})), saveSnapshot: vi.fn(async () => 7),
  getLatestSentiment: vi.fn(async () => null), getLastAlertedAnalysis: vi.fn(async () => null),
  saveAnalysis: vi.fn(async () => 42), markAnalysisSent: vi.fn(), getKeyStats: vi.fn(async () => null),
  getValuation: vi.fn(async () => null), savePersonaAnalysis: vi.fn(), getRunPersonaResults: vi.fn(),
}))
vi.mock('../providers/market', () => ({ fetchStock: vi.fn(async (ticker: string) => ({ ticker, current_price: 9600 })) }))
vi.mock('./portfolio', () => ({ computeTickerIndicators: vi.fn(async () => null), worthReanalyzing: vi.fn(async () => true) }))
vi.mock('../telegram/client', () => ({ sendTelegram: vi.fn(async () => true) }))
vi.mock('../ai/llm', async orig => ({ ...await orig<typeof import('../ai/llm')>(), callLlmWithModel: vi.fn() }))

import * as db from '../db/db'
import { callLlmWithModel } from '../ai/llm'
import { sendTelegram } from '../telegram/client'
import { enqueueDeepRun, handleConsensusJob, handlePersonaJob } from './deepRun'
import { worthReanalyzing } from './portfolio'

type Results = Awaited<ReturnType<typeof db.getRunPersonaResults>>
type Alerted = Awaited<ReturnType<typeof db.getLastAlertedAnalysis>>
const votes = (n: number) => Array.from({ length: n }, (_, i) =>
  ({ persona: `p${i}`, signal: 'bullish', confidence: 90, reasoning: 'ok' })) as unknown as Results

async function enqueued(): Promise<AnalysisJobRow[]> {
  expect(await enqueueDeepRun('bbca')).toBe(true)
  return vi.mocked(db.enqueueAnalysisJobs).mock.calls[0][0]
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('PERSONAS', 'buffett,graham')
  vi.stubEnv('CONSENSUS_MIN_PERSONAS', undefined)
  vi.stubEnv('SEND_TELEGRAM', 'true')
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

describe('enqueueDeepRun', () => {
  it('enqueues one job per persona plus consensus, sharing a run id', async () => {
    const jobs = await enqueued()
    expect(jobs.map(j => j.persona ?? j.kind)).toEqual(['buffett', 'graham', 'consensus'])
    expect(new Set(jobs.map(j => j.run_id)).size).toBe(1)
    expect(jobs[2].payload).toMatchObject({ ticker: 'BBCA.JK', snapshot_id: 7, held: false, expected_personas: 2 })
  })

  it('enqueues nothing when a run is active or the price has not moved', async () => {
    vi.mocked(db.hasActiveRun).mockResolvedValueOnce(true)
    expect(await enqueueDeepRun('BBCA')).toBe(false)
    vi.mocked(worthReanalyzing).mockResolvedValueOnce(false)
    expect(await enqueueDeepRun('BBCA')).toBe(false)
    expect(db.enqueueAnalysisJobs).not.toHaveBeenCalled()
  })

  it('reports a run lost to a concurrent enqueue', async () => {
    vi.mocked(db.enqueueAnalysisJobs).mockResolvedValueOnce(false as never)
    expect(await enqueueDeepRun('BBCA')).toBe(false)
  })
})

describe('handlePersonaJob', () => {
  it('fails on unparseable output so the worker retries, saving nothing', async () => {
    const [job] = await enqueued()
    vi.mocked(callLlmWithModel).mockResolvedValue({ text: 'I cannot say', model: 'm' })
    await expect(handlePersonaJob(job)).rejects.toThrow('unparseable')
    await expect(handlePersonaJob({ ...job, persona: 'nobody' })).rejects.toThrow('unknown persona')
    expect(db.savePersonaAnalysis).not.toHaveBeenCalled()
  })
})

describe('handleConsensusJob', () => {
  it('needs half of the expected personas', async () => {
    const job = (await enqueued())[2]
    vi.mocked(db.getRunPersonaResults).mockResolvedValue(votes(0))
    await expect(handleConsensusJob(job)).rejects.toThrow('only 0/2 persona results (need 1)')
    expect(callLlmWithModel).not.toHaveBeenCalled()
  })

  it('stores the verdict decided in code, whatever the model writes, then marks it sent', async () => {
    const job = (await enqueued())[2]
    vi.mocked(db.getRunPersonaResults).mockResolvedValue(votes(2))
    vi.mocked(callLlmWithModel).mockResolvedValue({ text: 'Sell it all.\nREKOMENDASI: CUT LOSS', model: 'm' })
    const { recommendation } = await handleConsensusJob(job)
    expect(recommendation).toBe('BUY')
    const call = vi.mocked(db.saveAnalysis).mock.calls[0]
    expect(call[2]).toBe('consensus:m')
    expect(call[3]).not.toContain('REKOMENDASI: CUT LOSS')
    expect(call.slice(5, 7)).toEqual(['BUY', false])
    expect(db.markAnalysisSent).toHaveBeenCalledExactlyOnceWith(42)
  })

  it('does not mark sent on a failed delivery, nor re-alert the same verdict that day', async () => {
    const job = (await enqueued())[2]
    vi.mocked(db.getRunPersonaResults).mockResolvedValue(votes(2))
    vi.mocked(callLlmWithModel).mockResolvedValue({ text: 'x', model: 'm' })
    vi.mocked(sendTelegram).mockResolvedValueOnce(false)
    await handleConsensusJob(job)
    vi.mocked(db.getLastAlertedAnalysis).mockResolvedValueOnce({ recommendation: 'BUY', analysed_at: new Date().toISOString() } as unknown as Alerted)
    await handleConsensusJob(job)
    expect(sendTelegram).toHaveBeenCalledTimes(1)
    expect(db.markAnalysisSent).not.toHaveBeenCalled()
  })
})
