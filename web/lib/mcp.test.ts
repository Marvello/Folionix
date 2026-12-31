// Auth tests run everywhere; the tool tests need a real Postgres (schema.sql + migrations):
//   TEST_DATABASE_URL=postgresql://… pnpm -C web exec vitest run lib/mcp.test.ts
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import pg from "pg";

const url = process.env.TEST_DATABASE_URL;
process.env.DATABASE_URL ??= url ?? "postgres://unused"; // pool is lazy: auth tests never connect
const TOKEN = "t".repeat(40);
const { handleMcp } = await import("./mcp");

const rpc = (method: string, params: unknown = {}, headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` }) =>
  handleMcp(new Request("http://x/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }));

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await rpc("tools/call", { name, arguments: args });
  expect(r.status).toBe(200);
  const { result } = await r.json();
  const text = result.content[0].text as string;
  return { isError: !!result.isError, text, data: result.isError ? null : JSON.parse(text) };
};

describe("MCP auth", () => {
  beforeEach(() => { process.env["MCP_API_TOKEN"] = TOKEN; });

  it("is disabled (503) when MCP_API_TOKEN is unset", async () => {
    delete process.env["MCP_API_TOKEN"];
    expect((await rpc("tools/list")).status).toBe(503);
  });

  it("refuses a missing or wrong token with 401 + WWW-Authenticate", async () => {
    for (const headers of [{}, { authorization: "Bearer nope" }, { authorization: TOKEN }] as Record<string, string>[]) {
      const r = await rpc("tools/list", {}, headers);
      expect(r.status).toBe(401);
      expect(r.headers.get("www-authenticate")).toMatch(/^Bearer /);
    }
  });

  it("locks an IP after repeated bad tokens, even for the right token", async () => {
    const ip = { "cf-connecting-ip": "203.0.113.9" };
    for (let i = 0; i < 5; i++) await rpc("tools/list", {}, { ...ip, authorization: "Bearer bad" });
    expect((await rpc("tools/list", {}, { ...ip, authorization: `Bearer ${TOKEN}` })).status).toBe(429);
  });

  it("does not count requests without a token towards the lock", async () => {
    const ip = { "cf-connecting-ip": "203.0.113.10" };
    for (let i = 0; i < 6; i++) expect((await rpc("tools/list", {}, ip)).status).toBe(401);
    expect((await rpc("tools/list", {}, { ...ip, authorization: `Bearer ${TOKEN}` })).status).toBe(200);
  });

  it("rejects bodies over 1 MiB", async () => {
    const r = await handleMcp(new Request("http://x/mcp", {
      method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: "x".repeat(1024 * 1024 + 1),
    }));
    expect(r.status).toBe(413);
  });

  it("lists only read tools for the right token", async () => {
    const r = await rpc("tools/list");
    expect(r.status).toBe(200);
    const names = ((await r.json()).result.tools as { name: string }[]).map((t) => t.name);
    expect(names).toContain("get_overview");
    expect(names.filter((n) => /^(add|create|delete|update|set|remove)_/.test(n))).toEqual([]);
  });
});

describe.skipIf(!url)("MCP tools (live Postgres)", () => {
  const c = new pg.Client({ connectionString: url });
  beforeAll(async () => {
    process.env["MCP_API_TOKEN"] = TOKEN;
    await c.connect();
    await c.query("truncate stock_transactions, stock_snapshots, llm_analyses, watchlist, weekly_reviews, stock_dividends, stock_classification restart identity cascade");
    await c.query("insert into stock_classification (ticker, name, sector) values ('BBCA.JK', 'PT Bank Central Asia Tbk.', 'Keuangan')");
    await c.query("insert into watchlist (ticker, kind, sector) values ('BBCA.JK', 'user', '')");
    await c.query("insert into stock_transactions (ticker, side, lots, price, fee, txn_at) values ('BBCA.JK', 'BUY', 10, 9000, 0, '2026-03-01T03:00:00Z')");
    await c.query("insert into stock_snapshots (ticker, fetched_at, current_price) values ('BBCA.JK', now(), 9500)");
    await c.query("insert into stock_dividends (ticker, amount, per_share, paid_at) values ('BBCA.JK', 50000, 50, '2026-04-10T03:00:00Z')");
    await c.query("insert into weekly_reviews (week_start, week_end, report_md, handover_md, stats, model) values ('2026-12-12', '2026-12-19', '# r', '# h', '{}', 'm')");
  });
  afterAll(() => c.end());

  it("every tool runs without a query error", async () => {
    const calls: [string, Record<string, unknown>][] = [
      ["get_overview", {}], ["get_overview", { period: "2026" }], ["list_stock_positions", {}],
      ["list_stock_transactions", { ticker: "bbca", from: "2026-01-01", to: "2026-12-31" }], ["get_stock", { ticker: "BBCA" }],
      ["list_watchlist", {}], ["list_gold", {}], ["list_funds", {}], ["list_bonds", {}],
      ["list_income", { from: "2026-01-01", to: "2026-12-31" }], ["get_weekly_review", {}], ["list_news", { ticker: "BBCA" }],
    ];
    for (const [name, args] of calls) {
      const r = await call(name, args);
      expect(r.isError, `${name}: ${r.text}`).toBe(false);
    }
  });

  it("returns the seeded portfolio", async () => {
    const [pos] = (await call("list_stock_positions")).data;
    expect(pos).toMatchObject({ ticker: "BBCA.JK", lots: 10, market_value: 9_500_000, unrealized_pnl: 500_000 });
    expect(pos).toMatchObject({ name: "PT Bank Central Asia Tbk.", sector: "Keuangan" });
    const overview = (await call("get_overview")).data;
    expect(overview).toMatchObject({ netWorth: 9_500_000, stockCost: 9_000_000 });
    expect(overview).not.toHaveProperty("totalInvested");
    expect((await call("list_watchlist")).data[0]).toMatchObject({ name: "PT Bank Central Asia Tbk.", sector: "Keuangan" });
    expect((await call("list_income", { from: "2026-04-01", to: "2026-04-30" })).data.dividends).toHaveLength(1);
    expect((await call("get_weekly_review")).data.recent_weeks).toEqual(["2026-12-19"]);
  });

  it("rejects bad input as a tool error", async () => {
    expect((await call("get_stock", { ticker: "DROP TABLE" })).isError).toBe(true);
    expect((await call("get_stock", { ticker: "ZZZZ" })).text).toMatch(/no data stored/);
  });
});
