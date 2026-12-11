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
