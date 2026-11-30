import { describe, it, expect, vi, beforeEach } from "vitest";

const query = vi.fn();
const auth = vi.fn();
const txQuery = vi.fn();
vi.mock("@/lib/db", () => ({
  getPool: () => ({ query }),
  withTransaction: async (fn: (c: { query: typeof txQuery }) => unknown) => fn({ query: txQuery }),
}));
vi.mock("@/lib/auth", () => ({ auth: () => auth() }));

const { insertStockTransaction, insertGoldPurchase, insertFundPurchase, deactivateGoldPurchase, fetchFilteredNews, deleteAccountCharge, promotePeer, saveSetting, resetSetting } = await import("./actions");

const txn = { ticker: "BBCA.JK", side: "BUY", lots: 1, price: 9000, fee: 0, txn_at: "2026-10-06", notes: "" };

describe("server actions", () => {
  beforeEach(() => {
    query.mockReset().mockResolvedValue({ rows: [] });
    txQuery.mockReset().mockResolvedValue({ rows: [] });
    auth.mockReset().mockResolvedValue({ user: { email: "a@b.c" } });
  });

  it("rejects calls without a session and never touches the DB", async () => {
    auth.mockResolvedValue(null);
    await expect(insertStockTransaction(txn)).rejects.toThrow("Unauthorized");
    await expect(deleteAccountCharge(1)).rejects.toThrow("Unauthorized");
    expect(query).not.toHaveBeenCalled();
  });

  it("validates input server-side", async () => {
    await expect(insertStockTransaction({ ...txn, price: -1 })).rejects.toThrow("Invalid price");   // 0 is allowed: bonus shares
    await expect(insertStockTransaction({ ...txn, lots: 1.5 })).rejects.toThrow("Invalid lots");
    await expect(insertStockTransaction({ ...txn, side: "GIFT" })).rejects.toThrow("Invalid side");
    await expect(insertStockTransaction({ ...txn, ticker: "BBCA" })).rejects.toThrow("Invalid ticker");
    expect(query).not.toHaveBeenCalled();
    expect(txQuery).not.toHaveBeenCalled();
  });

  it("refuses to oversell, checking under the per-ticker lock", async () => {
    txQuery.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ lots: 2 }] });
    // Returned, not thrown: prod Next.js masks thrown Server Action messages.
    expect(await insertStockTransaction({ ...txn, side: "SELL", lots: 3 })).toEqual({ error: "Cannot sell 3 lots; only 2 held" });
    expect(txQuery.mock.calls[0][0]).toMatch(/pg_advisory_xact_lock\(hashtext\('recompute_stock_position:' \|\| \$1\)\)/);
    expect(txQuery).toHaveBeenCalledTimes(2); // lock + check, no insert
  });

  it("sells within holdings: lock, check, insert in one transaction", async () => {
    txQuery.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ lots: 5 }] });
    await insertStockTransaction({ ...txn, side: "SELL", lots: 3 });
    expect(txQuery).toHaveBeenCalledTimes(3);
    expect(txQuery.mock.calls[2][0]).toMatch(/INSERT INTO stock_transactions/);
  });

  it("refuses a gold sell larger than the venue holds, after locking the venue", async () => {
    const gold = { venue: "Pegadaian", grams: 5, buy_price_per_gram: 1_500_000, purchased_at: "2026-10-06", notes: "", side: "SELL" };
    txQuery.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ net: -2 }] });
    expect(await insertGoldPurchase(gold)).toEqual({ error: "That would sell 2 g more than you hold in Pegadaian" });
    expect(txQuery.mock.calls[0][1]).toEqual(["holding:gold:Pegadaian"]);
    expect(txQuery.mock.calls[2][0]).toMatch(/FROM gold_purchases WHERE venue = \$1 AND active/);

    txQuery.mockReset().mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ net: 0 }] });
    expect(await insertGoldPurchase(gold)).toEqual({}); // selling exactly what's held is fine
  });

  it("checks fund holdings by fund code, and on deactivating a buy", async () => {
    const fund = { fund_code: "SCHPU", fund_name: "Fund", platform: "Bibit", currency: "IDR", units: 10, buy_nav_per_unit: 1000, purchased_at: "2026-10-06", notes: "", side: "SELL" };
    txQuery.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ net: -10 }] });
    expect((await insertFundPurchase(fund)).error).toMatch(/10 units more than you hold in SCHPU/);

    txQuery.mockReset()
      .mockResolvedValueOnce({ rows: [{ k: "Antam" }] }) // row's venue
      .mockResolvedValueOnce({ rows: [] })               // lock
      .mockResolvedValueOnce({ rows: [] })               // deactivate
      .mockResolvedValueOnce({ rows: [{ net: -1 }] });   // sells now exceed buys
    expect((await deactivateGoldPurchase(7)).error).toMatch(/hold in Antam/);
  });

  it("promotes only peer rows, behind the session + ticker guards", async () => {
    await expect(promotePeer("bbca")).rejects.toThrow("Invalid ticker");
    auth.mockResolvedValueOnce(null);
    await expect(promotePeer("BBCA.JK")).rejects.toThrow("Unauthorized");
    expect(query).not.toHaveBeenCalled();
    await promotePeer("BBCA.JK");
    expect(query.mock.calls[0][0]).toMatch(/SET kind = 'user' WHERE ticker = \$1 AND kind = 'peer'/);
    expect(query.mock.calls[0][1]).toEqual(["BBCA.JK"]);
  });

  it("caps the news page size", async () => {
    await fetchFilteredNews("All", 1_000_000, "2026-01-01T00:00:00Z");
    expect(query.mock.calls[0][1].at(-1)).toBe(200);
  });
});

describe("settings actions", () => {
  beforeEach(() => {
    query.mockReset().mockResolvedValue({ rows: [] });
    txQuery.mockReset().mockResolvedValue({ rows: [] });
    auth.mockReset().mockResolvedValue({ user: { email: "me@x.com" } });
  });

  it("rejects unauthenticated calls", async () => {
    auth.mockResolvedValue(null);
    await expect(saveSetting("GOLD_ALERT_PCT", "4")).rejects.toThrow("Unauthorized");
    expect(query).not.toHaveBeenCalled();
  });

  it("returns validation errors instead of writing", async () => {
    expect(await saveSetting("DATABASE_URL", "x")).toEqual({ error: expect.stringMatching(/Unknown/) });
    expect(await saveSetting("GOLD_ALERT_PCT", "abc")).toEqual({ error: expect.stringMatching(/number/) });
    query.mockResolvedValue({ rows: [{ key: "SIGNAL_PRICE_MAJOR", value: "4" }] });
    expect(await saveSetting("SIGNAL_PRICE_MINOR", "4")).toEqual({ error: expect.stringMatching(/lower/) });
    expect(query.mock.calls.some(([sql]) => /INSERT/.test(sql))).toBe(false);
  });

  it("upserts the normalised value with the editor's email", async () => {
    expect(await saveSetting("BOND_REG_CHECK_HOURS_WIB", "15,9")).toEqual({});
    const insert = query.mock.calls.find(([sql]) => /INSERT INTO app_settings/.test(sql))!;
    expect(insert[1]).toEqual(["BOND_REG_CHECK_HOURS_WIB", "9,15", "me@x.com"]);
  });

  it("reset deletes the row", async () => {
    expect(await resetSetting("GOLD_ALERT_PCT")).toEqual({});
    expect(query).toHaveBeenLastCalledWith("DELETE FROM app_settings WHERE key = $1", ["GOLD_ALERT_PCT"]);
  });
});
