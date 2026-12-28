// Web views of the shared DB row types (@folionix/lib). Only what the web needs to differ
// (joined columns, always-loaded fields) is stated here; use the lib row directly otherwise.
import type {
  BondCouponPaymentRow,
  BondCouponScheduleRow,
  BondHoldingRow,
  FundCatalogRow,
  FundPurchaseRow,
  FundSnapshotRow,
  GoldPurchaseRow,
  GoldSnapshotRow,
  LlmAnalysisRow,
  PositionRow,
  RecommendationAccuracyRow,
  StockSnapshotRow,
  WatchlistRow,
  WeeklyReviewRow,
} from "@folionix/lib";

/** A row read back from the DB: it has an id, and its notes column defaults to ''. */
type Saved<T extends { id?: number; notes: string | null }> = Omit<T, "id" | "notes" | "updated_at"> & { id: number; notes: string };

export type Position = Omit<PositionRow, "id" | "realized_pnl" | "updated_at"> & {
  realized_pnl: number | null;
  updated_at: string | null;
};

export type Snapshot = Pick<StockSnapshotRow, "name" | "sector" | "industry"> &
  Required<Pick<StockSnapshotRow,
    | "ticker" | "current_price" | "prev_close" | "day_change" | "day_change_pct" | "high_52w" | "low_52w" | "volume"
    | "pe" | "pb" | "roe_pct" | "div_yield_pct" | "profit_margin_pct" | "debt_to_equity" | "beta" | "eps"
    | "market_cap_raw" | "revenue_raw">> & { fetched_at: string | null };

export type Analysis = Pick<LlmAnalysisRow, "id" | "ticker" | "raw_output" | "model"> &
  Required<Pick<LlmAnalysisRow, "recommendation" | "clean_html">> & { analysed_at: string | null };

export type WatchRow = Omit<Required<WatchlistRow>, "id" | "added_at"> & { id?: number; added_at: string | null };

export interface NewsRow {
  id: number;
  ticker: string | null;
  source: string;
  headline: string;
  summary: string | null;
  url: string;
  published_at: string | null;
  fetched_at?: string | null;
  sentiment_score?: number | null;
  themes?: string | null;
  catalyst?: string | null;
  risk?: string | null;
}

export type GoldPurchase = Saved<GoldPurchaseRow>;

export type GoldPrice = Required<Omit<GoldSnapshotRow, "id">>;

export type AccuracyRow = Pick<RecommendationAccuracyRow,
  "ticker" | "recommendation" | "analysed_at" | "price_at_rec" | "price_after" | "actual_change_pct" | "correct">;

export type FundCatalogItem = Required<Omit<FundCatalogRow, "updated_at">> & { updated_at: string | null };

export type FundPurchase = Saved<FundPurchaseRow> & { fund_name: string; platform: string; currency: string };

// latest_fund_navs view: snapshot joined to the catalog, so NAV fields can be null.
export type FundNav = Required<Omit<FundSnapshotRow, "id" | "nav" | "nav_at">> & {
  nav: number | null;
  nav_at: string | null;
  currency: string;
};

export type ForexRate = {
  id: number;
  base_currency: string;
  quote_currency: string;
  rate: number;
  rate_at: string;
  fetched_at: string;
};

export type BondCouponPayment = Saved<BondCouponPaymentRow> & { created_at: string };

export type BondHolding = Omit<Saved<BondHoldingRow>, "series_type" | "coupon_rate" | "maturity_date"> & {
  series_type: "SR" | "ORI" | "SBR" | "ST" | "CORP";
  coupon_rate: number | null;
  maturity_date: string | null;
  platform: string;
  purchase_price: number | null;
  purchased_at: string;
};

export type BondCouponSchedule = Required<BondCouponScheduleRow>;

export type WeeklyReview = Required<Omit<WeeklyReviewRow, "stats">> & {
  stats: {
    net_worth?: number;
    net_worth_week_ago?: number | null;
    wow_pct?: number | null;
    combined_pnl?: number;
    total_return?: number;
    rec_total?: number;
    rec_changed?: number;
    accuracy_pct?: number | null;
    accuracy_n?: number;
  } | null;
};
