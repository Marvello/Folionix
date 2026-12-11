import { describe, it, expect } from "vitest";
import { periodOptions, inPeriod, ALL_TIME } from "./period";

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
