// Weighted-average ledger fold shared by web and app. Folds a chronological
// list of BUY/SELL lots into net position, average buy price, remaining cost
// basis, and realized P&L. A SELL never changes the average buy price; it
// realizes (sell − avg) × qty and reduces the open quantity. This mirrors the
// SQL recompute_stock_position() trigger used for the portfolio_positions cache.

export interface LedgerLot {
  side: 'BUY' | 'SELL'
  qty: number
  price: number
  at?: string
}

export interface LedgerResult {
  netQty: number
  avgBuy: number
  totalBuyCost: number
  realizedPnl: number
  /** Realized P&L of each SELL, with the sell's `at` — lets callers scope realized to a period. */
  sells: { at?: string; pnl: number }[]
}

export function foldWeightedAvg(lots: LedgerLot[]): LedgerResult {
  let qty = 0
  let avg = 0
  let realized = 0
  const sells: { at?: string; pnl: number }[] = []
  for (const lot of lots) {
    if (lot.side === 'BUY') {
      const newQty = qty + lot.qty
      avg = newQty > 0 ? (avg * qty + lot.price * lot.qty) / newQty : 0
      qty = newQty
    } else {
      const sellQty = Math.min(lot.qty, qty)
      const pnl = (lot.price - avg) * sellQty
      realized += pnl
      sells.push({ at: lot.at, pnl })
      qty -= sellQty
      if (qty === 0) avg = 0
    }
  }
  return { netQty: qty, avgBuy: avg, totalBuyCost: qty * avg, realizedPnl: realized, sells }
}

export interface StockTxn {
  ticker: string
  side: 'BUY' | 'SELL'
  lots: number
  price: number
  fee?: number | null
  txn_at: string
}

/**
 * Realized P&L of each stock SELL, folded over each ticker's full history the
 * same way as the SQL recompute_stock_position() trigger: a BUY's fee goes into
 * the average cost; a SELL realizes (price − avg) × shares − fee. A ticker's
 * sells sum to portfolio_positions.realized_pnl. `txns` must be ordered by
 * txn_at, id (the trigger's order).
 */
export function stockRealizedSells(txns: StockTxn[]): { ticker: string; at: string; pnl: number }[] {
  const state = new Map<string, { lots: number; avg: number }>()
  const out: { ticker: string; at: string; pnl: number }[] = []
  for (const t of txns) {
    const s = state.get(t.ticker) ?? { lots: 0, avg: 0 }
    const fee = t.fee ?? 0
    if (t.side === 'BUY') {
      const lots = s.lots + t.lots
      s.avg = (s.avg * s.lots * 100 + t.price * t.lots * 100 + fee) / (lots * 100)
      s.lots = lots
    } else {
      const sell = Math.min(t.lots, s.lots)
      out.push({ ticker: t.ticker, at: t.txn_at, pnl: (t.price - s.avg) * sell * 100 - fee })
      s.lots -= sell
      if (s.lots === 0) s.avg = 0
    }
    state.set(t.ticker, s)
  }
  return out
}
