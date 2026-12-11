import { describe, it, expect } from "vitest";
import { periodOptions, inPeriod, realizedSells, ALL_TIME } from "./period";

describe("periodOptions", () => {
  it("is the last three WIB years plus all time", () => {
    // 2025-12-31 18:00 UTC is already 2026 in WIB
    expect(periodOptions(new Date("2025-12-31T18:00:00Z"))).toEqual(["2026", "2025", "2024", ALL_TIME]);
  });
});

describe("inPeriod", () => {
  it("matches plain dates and WIB-converted timestamps", () => {
    expect(inPeriod("2026-03-01", "2026")).toBe(true);
    expect(inPeriod("2025-12-31T20:00:00Z", "2026")).toBe(true); // 03:00 WIB Jan 1
    expect(inPeriod("2025-06-01", "2026")).toBe(false);
    expect(inPeriod("2019-01-01", ALL_TIME)).toBe(true);
  });
});

describe("realizedSells", () => {
  it("folds fees like the SQL trigger and keeps each sell's date", () => {
    const t = (side: "BUY" | "SELL", lots: number, price: number, fee: number, txn_at: string) =>
      ({ ticker: "BBCA.JK", side, lots, price, fee, txn_at, notes: null });
    const sells = realizedSells([
      t("BUY", 2, 1000, 200, "2024-01-01T02:00:00Z"),   // avg = (200000 + 200) / 200 = 1001
      t("SELL", 1, 1200, 100, "2025-05-01T02:00:00Z"),  // (1200 − 1001) × 100 − 100 = 19800
      t("SELL", 1, 900, 0, "2026-02-01T02:00:00Z"),     // (900 − 1001) × 100 = −10100
    ]);
    expect(sells.map((s) => s.pnl)).toEqual([19800, -10100]);
    expect(sells[0].at).toBe("2025-05-01T02:00:00Z");
  });
});
