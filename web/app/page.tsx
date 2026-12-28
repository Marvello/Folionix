import Link from "next/link";
import { getPool } from "@/lib/db";
import { displayTicker, fmtIdr, fmtIdrCompact, fmtSigned, fmtWibDate, fmtAgo, dirGlyph, tone } from "@/lib/format";
import { aggregatePortfolio } from "@folionix/lib";
import type { Position, Snapshot, NewsRow, GoldPurchase, GoldPrice, BondHolding, BondCouponSchedule, BondCouponPayment, FundPurchase, FundNav } from "@/lib/types";
import type { StockTransactionRow, StockDividendRow, DividendScheduleRow } from "@folionix/lib";
import { buildCalendarEvents } from "@/lib/calendarEvents";
import MetricCard from "@/components/MetricCard";
import ActivityCalendar from "@/components/ActivityCalendar";
import Delta from "@/components/Delta";
import YearFilter from "@/components/YearFilter";
import { ALL_TIME, periodOptions, periodLabel, inPeriod } from "@/lib/period";

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string }>;
}) {
  const periods = periodOptions();
  const requested = (await searchParams).period;
  const period = requested && periods.includes(requested) ? requested : periods[0];
  const pool = getPool();
  const [posRes, snapRes, newsRes, goldPurRes, goldPriceRes, bondRes, bondCalRes, schedRes, bondPayRes, fundPurRes, fundNavRes, fxRes, stockDivRes, fundDistRes, chgRes, txnRes, divSchedRes] = await Promise.all([
    pool.query("SELECT avg_price, lots, ticker, realized_pnl FROM portfolio_positions WHERE active = true"),
    pool.query("SELECT ticker, current_price, fetched_at FROM latest_snapshots"),
    pool.query("SELECT * FROM news_cache ORDER BY published_at DESC LIMIT 8"),
    pool.query("SELECT * FROM gold_purchases WHERE active = true"),
    pool.query("SELECT * FROM latest_gold_prices"),
    pool.query("SELECT principal, purchase_price FROM bond_holdings WHERE active = true"),
    pool.query("SELECT id, series_code, principal, coupon_rate, purchased_at, active FROM bond_holdings WHERE active = true"),
    pool.query("SELECT * FROM bond_coupon_schedule"),
    pool.query("SELECT bond_holding_id, paid_at, amount FROM bond_coupon_payments"),
    pool.query("SELECT fund_code, units, buy_nav_per_unit, currency, side, purchased_at, id FROM fund_purchases WHERE active = true"),
    pool.query("SELECT fund_code, nav FROM latest_fund_navs"),
    pool.query("SELECT base_currency, quote_currency, rate FROM latest_forex_rates WHERE quote_currency = 'IDR'"),
    pool.query("SELECT ticker, amount, per_share, paid_at, notes FROM stock_dividends"),
    pool.query("SELECT amount, paid_at FROM fund_distributions"),
    pool.query("SELECT amount, charged_at FROM account_charges"),
    pool.query("SELECT ticker, side, lots, price, fee, txn_at, notes FROM stock_transactions ORDER BY txn_at ASC, id ASC"),
    pool.query("SELECT * FROM dividend_schedule"),
  ]);

  const positions = posRes.rows as Position[];
  const snaps = snapRes.rows as Snapshot[];
  const news = newsRes.rows as NewsRow[];
  const goldPurchases = goldPurRes.rows as GoldPurchase[];
  const goldPrices = goldPriceRes.rows as GoldPrice[];
  const bonds = bondRes.rows as BondHolding[];
  const bondHoldings = bondCalRes.rows as BondHolding[];
  const schedules = schedRes.rows as BondCouponSchedule[];
  const bondPayments = bondPayRes.rows as BondCouponPayment[];
  const fundPurchases = fundPurRes.rows as FundPurchase[];
  const fundNavs = fundNavRes.rows as FundNav[];
  const fxToIdr = new Map(
    (fxRes.rows as { base_currency: string; rate: number }[]).map((r) => [r.base_currency, r.rate])
  );
  const stockDividends = stockDivRes.rows as StockDividendRow[];
  const fundDistributions = fundDistRes.rows as { amount: number; paid_at: string }[];
  const stockTxns = txnRes.rows as StockTransactionRow[];
  const dividendSchedule = divSchedRes.rows as DividendScheduleRow[];

  const calendarEvents = buildCalendarEvents({
    bondSchedules: schedules,
    bondHoldings,
    bondPayments,
    stockTxns,
    stockDividends,
    dividendSchedule,
    positions,
    goldPurchases,
    fundPurchases,
    fxToIdr,
  });

  // Data freshness
  const newestFetch = snaps.reduce<string | null>(
    (acc, s) => (s.fetched_at && (!acc || s.fetched_at > acc) ? s.fetched_at : acc),
    null,
  );

  // Flows (income, fees, realized) follow the period; value and unrealized
  // P&L are always as of now.
  const scoped = period !== ALL_TIME;
  const inSel = (at: string) => inPeriod(at, period);
  const charges = chgRes.rows as { amount: number; charged_at: string }[];
  const {
    netWorth, combinedPnl, totalIncome, totalRealized, totalCapital,
    totalCharges, totalReturn, products, totalProductCost,
  } = aggregatePortfolio({
    positions,
    snapshots: snaps,
    goldPurchases,
    goldPrices,
    bonds,
    bondPayments: bondPayments.filter((p) => inSel(p.paid_at)),
    fundPurchases,
    fundNavs,
    fxToIdr,
    stockDividends: stockDividends.filter((d) => inSel(d.paid_at)),
    fundDistributions: fundDistributions.filter((d) => inSel(d.paid_at)),
    accountCharges: charges.filter((c) => inSel(c.charged_at)),
    realizedScope: scoped ? { inPeriod: inSel, stockTxns } : undefined,
  });
  const pl = periodLabel(period);

  // Non-semantic allocation tokens (globals.css --color-product-*): never the
  // gain/loss/signal/brand hues, so a bar segment never reads as a market state.
  const PRODUCT_COLOR: Record<string, string> = {
    Stocks: "var(--color-product-stocks)",
    Gold: "var(--color-product-gold)",
    Bonds: "var(--color-product-bonds)",
    Funds: "var(--color-product-funds)",
  };

  return (
    <div className="space-y-6">
      <h1 className="sr-only">Dashboard</h1>
      <YearFilter label="Income, fees & realized in" options={periods} value={period} hrefFor={(y) => `/?period=${y}`} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5 sm:gap-4">
        <MetricCard
          label="Net Worth"
          value={fmtIdrCompact(netWorth)}
          fullValue={fmtIdr(netWorth)}
          sub={newestFetch ? `synced ${fmtAgo(newestFetch)} · yfinance` : undefined}
        />
        <MetricCard
          label="Capital"
          value={fmtSigned(totalCapital, fmtIdrCompact)}
          fullValue={fmtSigned(totalCapital, fmtIdr)}
          color={tone(totalCapital)}
          glyph={dirGlyph(totalCapital)}
          sub={`Unreal. (now) ${fmtSigned(combinedPnl, fmtIdrCompact)} · Real. ${scoped ? `${pl} ` : ""}${fmtSigned(totalRealized, fmtIdrCompact)}`}
        />
        <MetricCard
          label={`Income (${pl})`}
          value={fmtIdrCompact(totalIncome)}
          fullValue={fmtIdr(totalIncome)}
          color={totalIncome > 0 ? "up" : undefined}
          glyph={dirGlyph(totalIncome)}
          sub="Dividends + distributions + coupons"
        />
        <MetricCard
          label={`Fees (${pl})`}
          value={fmtSigned(-totalCharges, fmtIdrCompact)}
          fullValue={fmtSigned(-totalCharges, fmtIdr)}
          color={totalCharges > 0 ? "down" : undefined}
          glyph={dirGlyph(-totalCharges)}
          sub="Data + stamp + late fees"
        />
        <MetricCard
          label="Total Return"
          value={fmtSigned(totalReturn, fmtIdrCompact)}
          fullValue={fmtSigned(totalReturn, fmtIdr)}
          color={tone(totalReturn)}
          glyph={dirGlyph(totalReturn)}
          sub={scoped ? `Unrealized now + ${pl} realized, income − fees` : "Capital + Income − Fees"}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <section>
            <h2 className="mb-2 font-semibold text-tprimary">By Product</h2>
            {netWorth > 0 && (
              <div className="mb-3">
                <div className="flex h-2 overflow-hidden rounded-full bg-edge">
                  {products.map(
                    (pr) =>
                      pr.value > 0 && (
                        <div
                          key={pr.name}
                          style={{ width: `${(pr.value / netWorth) * 100}%`, backgroundColor: PRODUCT_COLOR[pr.name] }}
                        />
                      ),
                  )}
                </div>
                <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-caption text-tdim">
                  {products.map(
                    (pr) =>
                      pr.value > 0 && (
                        <span key={pr.name} className="flex items-center gap-1.5">
                          <span
                            className="h-2 w-2 rounded-sm"
                            style={{ backgroundColor: PRODUCT_COLOR[pr.name] }}
                          />
                          {pr.name}{" "}
                          <span className="num text-tmuted">
                            {((pr.value / netWorth) * 100).toFixed(0)}%
                          </span>
                        </span>
                      ),
                  )}
                </div>
              </div>
            )}
            <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-xs font-semibold text-tdim">
                  <th className="pb-2 pr-4 text-left">PRODUCT</th>
                  <th className="pb-2 pr-6 text-right">CURRENT VALUE</th>
                  <th className="pb-2 pr-6 text-right">INCOME ({pl.toUpperCase()})</th>
                  <th className="pb-2 text-right">P&amp;L</th>
                </tr>
              </thead>
              <tbody>
                {products.map((pr) => {
                  const pct = pr.cost ? (pr.pnl / pr.cost) * 100 : null;
                  const hasValue = pr.value > 0;
                  return (
                    <tr key={pr.name} className="border-t border-edge">
                      <td className="py-2 pr-4 font-medium text-tprimary">
                        <span className="inline-flex items-center gap-2">
                          <span className="h-2 w-2 shrink-0 rounded-sm" style={{ backgroundColor: PRODUCT_COLOR[pr.name] }} />
                          {pr.name}
                        </span>
                      </td>
                      <td className="num py-2 pr-6 text-right">{hasValue ? fmtIdr(pr.value) : "N/A"}</td>
                      <td className="num py-2 pr-6 text-right">
                        <span className={pr.income > 0 ? "text-up" : "text-tdim"}>
                          {pr.income > 0 ? fmtSigned(pr.income, fmtIdr) : "—"}
                        </span>
                      </td>
                      <td className="num whitespace-nowrap py-2 text-right">
                        <Delta value={hasValue ? pr.pnl : null} fmt={fmtIdr} empty="N/A" />
                        {pct != null && hasValue && <Delta value={pct} paren glyph={false} className="ml-1 text-xs" />}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="border-t border-edge font-semibold">
                  <td className="py-2 pr-4">Total</td>
                  <td className="num py-2 pr-6 text-right">{netWorth > 0 ? fmtIdr(netWorth) : "N/A"}</td>
                  <td className="num py-2 pr-6 text-right">
                    <span className={totalIncome > 0 ? "text-up" : "text-tdim"}>
                      {totalIncome > 0 ? fmtSigned(totalIncome, fmtIdr) : "—"}
                    </span>
                  </td>
                  <td className="num whitespace-nowrap py-2 text-right">
                    <Delta value={netWorth > 0 ? combinedPnl : null} fmt={fmtIdr} empty="N/A" />
                    {totalProductCost > 0 && netWorth > 0 && (
                      <Delta value={(combinedPnl / totalProductCost) * 100} paren glyph={false} className="ml-1 text-xs" />
                    )}
                  </td>
                </tr>
              </tfoot>
            </table>
            </div>
          </section>
        </div>

        <section className="space-y-6">
          {calendarEvents.length > 0 && (
            <ActivityCalendar events={calendarEvents} />
          )}
          <div>
          <h2 className="mb-2 font-semibold text-tprimary">Latest News</h2>
          {news.length === 0 ? (
            <p className="text-sm text-tdim">No news available.</p>
          ) : (
            <ul className="space-y-3">
              {news.map((n) => (
                <li key={n.id}>
                  <Link href={`/news?id=${n.id}`} className="text-sm text-tsecondary hover:text-tprimary">
                    {n.headline}
                  </Link>
                  <div className="mt-0.5 text-xs text-tdim">
                    <span className={n.ticker ? "text-accent" : "text-warn"}>
                      {n.ticker ? displayTicker(n.ticker) : "MACRO"}
                    </span>{" "}
                    · {n.source} · {fmtWibDate(n.published_at)}
                  </div>
                </li>
              ))}
            </ul>
          )}
          </div>
        </section>
      </div>
    </div>
  );
}
