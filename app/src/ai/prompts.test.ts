import { describe, it, expect } from 'vitest'
import type { StockSnapshotRow } from '../../../lib/types'

const mockSnap: StockSnapshotRow = {
  ticker: 'BBCA.JK', current_price: 9600, day_change: 100, day_change_pct: 1.05,
  high_52w: 10200, low_52w: 8400,
  market_cap_raw: 1.15e14, pe: 15.3, pb: 2.2, div_yield_pct: 3.1,
  volume: 12_000_000,
  lots: 10, avg_price: 9000, unrealized_pnl: 600, unrealized_pnl_pct: 6.67, total_pnl: 600_000,
}

describe('buildPrompt', () => {
  it('includes ticker and price', async () => {
    const { buildPrompt } = await import('./prompts.js')
    const prompt = buildPrompt(mockSnap, null, 'LIGHT')
    expect(prompt).toContain('BBCA')
    expect(prompt).toContain('9.600')  // IDR formatted
  })

  it('includes depth instruction for DEEP', async () => {
    const { buildPrompt } = await import('./prompts.js')
    const prompt = buildPrompt(mockSnap, null, 'DEEP')
    expect(prompt.length).toBeGreaterThan(500)
  })

  it('includes news sentiment when provided', async () => {
    const { buildPrompt } = await import('./prompts.js')
    const prompt = buildPrompt(mockSnap, null, 'FULL', 'Positive: bank sector growing')
    expect(prompt).toContain('Positive: bank sector growing')
  })

  it('adds a decisive-action guardrail for a held position when sentiment present', async () => {
    const { buildPrompt } = await import('./prompts.js')
    const prompt = buildPrompt(mockSnap, null, 'FULL', 'Sentiment score: -4/5 (strongly bearish).\nBad news')
    expect(prompt).toContain('strongly bearish (-3 or lower)')
    expect(prompt).toContain('CUT LOSS or TRIM')
  })

  it('bars BUY on strongly bearish sentiment for a watchlist ticker', async () => {
    const { buildPrompt } = await import('./prompts.js')
    const watch: StockSnapshotRow = { ...mockSnap, avg_price: 0, lots: 0 }
    const prompt = buildPrompt(watch, null, 'FULL', 'Sentiment score: -4/5 (strongly bearish).\nBad news')
    expect(prompt).toContain('do NOT issue BUY')
  })

  it('strips .JK suffix from ticker', async () => {
    const { buildPrompt } = await import('./prompts.js')
    const prompt = buildPrompt(mockSnap, null, 'FULL')
    expect(prompt).not.toContain('BBCA.JK')
    expect(prompt).toContain('BBCA')
  })

  it('omits fundamentals block for LIGHT depth', async () => {
    const { buildPrompt } = await import('./prompts.js')
    const prompt = buildPrompt(mockSnap, null, 'LIGHT')
    expect(prompt).not.toContain('FUNDAMENTALS')
  })

  it('prints the stored dividend percent as-is', async () => {
    const { buildPrompt } = await import('./prompts.js')
    expect(buildPrompt(mockSnap, null, 'FULL')).toContain('3.10%')
  })

  it('includes fundamentals block for FULL depth', async () => {
    const { buildPrompt } = await import('./prompts.js')
    const prompt = buildPrompt(mockSnap, null, 'FULL')
    expect(prompt).toContain('FUNDAMENTALS')
    expect(prompt).toContain('P/E')
    expect(prompt).toContain('P/B')
  })

  it('never asks for data it does not supply, and forbids inventing figures', async () => {
    const { buildPrompt } = await import('./prompts.js')
    const prompt = buildPrompt(mockSnap, null, 'DEEP')
    expect(prompt).not.toContain('Sector Comparison')
    expect(prompt).toContain('GROUNDING RULES')
  })

  it('renders missing data as N/A, and a watchlist ticker is not "BREAKEVEN"', async () => {
    const { buildPrompt } = await import('./prompts.js')
    const prompt = buildPrompt(
      { ...mockSnap, high_52w: null, low_52w: null, avg_price: 0, lots: 0, unrealized_pnl_pct: null },
      null, 'FULL',
    )
    expect(prompt).toContain('52W High : N/A | 52W Low: N/A')
    expect(prompt).not.toContain('Rp 0')
    expect(prompt).not.toContain('BREAKEVEN')
    expect(prompt).toContain('👀 WATCHLIST')
  })

  it('includes investor position block when avg_price is set', async () => {
    const { buildPrompt } = await import('./prompts.js')
    const prompt = buildPrompt(mockSnap, null, 'FULL')
    expect(prompt).toContain('INVESTOR POSITION')
    expect(prompt).toContain('Lots Held')
  })

  it('includes company name and sector when metadata is provided', async () => {
    const { buildPrompt } = await import('./prompts.js')
    const prompt = buildPrompt(mockSnap, null, 'FULL', undefined, {
      name: 'Bank Central Asia',
      sector: 'Financial Services',
      industry: 'Banks - Diversified',
    })
    expect(prompt).toContain('BBCA — Bank Central Asia')
    expect(prompt).toContain('Sector: Financial Services | Banks - Diversified')
  })

  it('omits name/sector line when metadata is not provided', async () => {
    const { buildPrompt } = await import('./prompts.js')
    const prompt = buildPrompt(mockSnap, null, 'FULL')
    expect(prompt).not.toContain('Sector:')
    expect(prompt).toContain('=== BBCA ===')
  })

  it('includes a WIB session label in the prompt', async () => {
    const { buildPrompt } = await import('./prompts.js')
    const prompt = buildPrompt(mockSnap, null, 'FULL')
    expect(prompt).toContain('=== MARKET SESSION:')
    // Session label matches one of the known patterns
    const sessionPatterns = [
      'SESSION 1 OPEN',
      'SESSION 1 —',
      'SESSION 1 CLOSE',
      'SESSION 2 OPEN',
      'SESSION 2 —',
      'MARKET CLOSE',
      'PORTFOLIO UPDATE',
    ]
    const hasSession = sessionPatterns.some((p) => prompt.includes(p))
    expect(hasSession).toBe(true)
  })

  it('requires a REKOMENDASI line with the position vocabulary when held', async () => {
    const { buildPrompt } = await import('./prompts.js')
    const prompt = buildPrompt(mockSnap, null, 'FULL')
    expect(prompt).toContain('REKOMENDASI:')
    expect(prompt).toContain('independent of position size')
    expect(prompt).toContain('Recommended Action')
  })

  it('asks for a pure entry signal without the P&L threshold for watchlist tickers', async () => {
    const { buildPrompt } = await import('./prompts.js')
    const prompt = buildPrompt({ ...mockSnap, avg_price: 0, lots: 0 }, null, 'LIGHT')
    expect(prompt).toContain('Entry Signal')
    expect(prompt).toContain('REKOMENDASI:')
    expect(prompt).not.toContain('Rp 1.000.000')
  })

  it('renders a TECHNICALS block when indicators are provided', async () => {
    const { buildPrompt } = await import('./prompts.js')
    const prompt = buildPrompt(mockSnap, null, 'FULL', undefined, undefined, {
      sma20: 9400, sma50: 9200, rsi14: 62, mom1wPct: 3.2, volRatio20: 1.4, relStrength1wPct: 2.1,
    })
    expect(prompt).toContain('TECHNICALS (daily):')
    expect(prompt).toContain('SMA20')
    expect(prompt).toContain('RSI(14): 62 (bullish)')
    expect(prompt).toContain('vs IHSG 1W: +2.1pp')
    expect(prompt).toContain('Volume vs 20d avg: 1.4x')
  })

  it('omits the TECHNICALS block without indicators', async () => {
    const { buildPrompt } = await import('./prompts.js')
    const prompt = buildPrompt(mockSnap, null, 'FULL')
    expect(prompt).not.toContain('TECHNICALS')
  })

  it('adds key stats to FUNDAMENTALS (FULL/DEEP), leaving out missing values', async () => {
    const { buildPrompt } = await import('./prompts.js')
    const build = (depth: 'LIGHT' | 'FULL', ks: Parameters<typeof buildPrompt>[8]) =>
      buildPrompt(mockSnap, null, depth, undefined, undefined, null, null, null, ks)
    const full = {
      return_on_equity: 0.213, profit_margins: 0.5, ebitda_margins: 0.61, trailing_eps: 445.5,
      total_debt: 2.5e12, total_cash: 8e11, revenue_growth: 0.082, earnings_growth: -0.041,
    }
    const prompt = build('FULL', full)
    expect(prompt).toContain('- ROE: 21.3% | Net Margin: 50.0% | EBITDA Margin: 61.0%')
    expect(prompt).toContain('- EPS (TTM): Rp 445,50')
    expect(prompt).toContain('- Total Debt: Rp 2,50T | Total Cash: Rp 800,00B')
    expect(prompt).toContain('- Revenue Growth YoY: +8.2% | Earnings Growth YoY: -4.1%')
    expect(build('LIGHT', full)).not.toContain('ROE:')

    // Banks: yahoo sends EBITDA margin 0; other fields can be missing
    const bank = build('FULL', { return_on_equity: 0.2, ebitda_margins: 0, total_debt: null, total_cash: null })
    expect(bank).toContain('- ROE: 20.0%\n')
    expect(bank).not.toContain('EBITDA Margin')
    expect(bank).not.toContain('Total Debt')
    expect(build('FULL', null)).toBe(buildPrompt(mockSnap, null, 'FULL'))
  })

  it('adds the VALUATION block and a grounded DEEP sector comparison only when valuation is supplied', async () => {
    const { buildPrompt } = await import('./prompts.js')
    const v = 'P/E 10.7× · vs peers 10.0× (+8%, on par, n=8)'
    const deep = buildPrompt(mockSnap, null, 'DEEP', undefined, { name: 'Indofood CBP', sector: 'Barang Konsumen Primer', industry: 'Makanan Olahan' }, null, v)
    expect(deep).toContain(`- ${v}`)
    expect(deep).toContain('Sector Comparison section using ONLY the VALUATION block')
    expect(deep).toContain('Sector: Barang Konsumen Primer | Makanan Olahan')
    expect(buildPrompt(mockSnap, null, 'LIGHT', undefined, undefined, null, v)).not.toContain('VALUATION')
    expect(buildPrompt(mockSnap, null, 'DEEP')).not.toContain('Sector Comparison')
  })

  it('shows peers and bars a passive HOLD on a held laggard', async () => {
    const { buildPrompt } = await import('./prompts.js')
    const lag = { ownPct: -8, peerMedianPct: 1, gapPp: -9, rank: 5, of: 5 }
    const prompt = buildPrompt(mockSnap, null, 'FULL', undefined, undefined, null, null, lag)
    expect(prompt).toContain('-8.0% vs peer median +1.0% (-9.0pp) — rank 5 of 5')
    expect(prompt).toContain('Do NOT answer HOLD')
    const leader = buildPrompt(mockSnap, null, 'FULL', undefined, undefined, null, null, { ...lag, ownPct: 3, gapPp: 2, rank: 1 })
    expect(leader).toContain('leader or a laggard')
    expect(leader).not.toContain('Do NOT answer HOLD')
  })

  it('never applies the laggard rule to a watchlist ticker', async () => {
    const { buildPrompt } = await import('./prompts.js')
    const watch: StockSnapshotRow = { ...mockSnap, avg_price: 0, lots: 0 }
    const prompt = buildPrompt(watch, null, 'FULL', undefined, undefined, null, null, { ownPct: -8, peerMedianPct: 1, gapPp: -9, rank: 5, of: 5 })
    expect(prompt).not.toContain('Do NOT answer HOLD')
  })
})
