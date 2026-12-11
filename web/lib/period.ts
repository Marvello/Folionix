import type { StockTransaction } from "@/lib/types";
import { wibDateKey } from "@/lib/format";

// Year filter shared by the Stocks and Bonds pages: the current WIB year, the
// two before it, and "all" (all time). Newest first.
export const ALL_TIME = "all";
export function periodOptions(now: Date = new Date()): string[] {
  const y = Number(wibDateKey(now).slice(0, 4));
  return [String(y), String(y - 1), String(y - 2), ALL_TIME];
}

export function periodLabel(period: string): string {
  return period === ALL_TIME ? "All time" : period;
}

/** True when a date ("YYYY-MM-DD") or timestamp falls in the period's WIB year. */
export function inPeriod(at: string, period: string): boolean {
  if (period === ALL_TIME) return true;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(at) ? at : wibDateKey(new Date(at));
  return day.startsWith(period);
}

/**
 * Realized P&L of each SELL, folded over a ticker's full history in the same
 * way as the SQL recompute_stock_position() trigger: a BUY's fee goes into the
 * average cost; a SELL realizes (price − avg) × shares − fee. Summing every
 * sell of a ticker gives portfolio_positions.realized_pnl.
 * `txns` must be ordered by txn_at, id (the trigger's order).
 */
export function realizedSells(txns: StockTransaction[]): { ticker: string; at: string; pnl: number }[] {
  const state = new Map<string, { lots: number; avg: number }>();
  const out: { ticker: string; at: string; pnl: number }[] = [];
  for (const t of txns) {
    const s = state.get(t.ticker) ?? { lots: 0, avg: 0 };
    const fee = t.fee ?? 0;
    if (t.side === "BUY") {
      const lots = s.lots + t.lots;
      s.avg = (s.avg * s.lots * 100 + t.price * t.lots * 100 + fee) / (lots * 100);
      s.lots = lots;
    } else {
      const sell = Math.min(t.lots, s.lots);
      out.push({ ticker: t.ticker, at: t.txn_at, pnl: (t.price - s.avg) * sell * 100 - fee });
      s.lots -= sell;
      if (s.lots === 0) s.avg = 0;
    }
    state.set(t.ticker, s);
  }
  return out;
}
