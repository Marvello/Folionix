# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## References
- **knowledge/design.md** : brand guideline for Folionix its identity and styling it need to follow.

## What This Is

Indonesian stock portfolio (IDX) analyzer. Fetches market data via yahoo-finance2, runs LLM analysis via Vercel AI SDK (Ollama or any OpenAI-compatible gateway), sends alerts to Telegram, stores everything in self-hosted Postgres, and provides a Next.js + Tailwind dashboard (`web/`). Node 24 + TypeScript backend (`app/`); Node 24 frontend (`web/`).

## Project Structure

```
app/                        # Node 24 TypeScript backend (ESM, esbuild)
├── package.json            # deps + scripts: bot/graph/worker/prices/portfolio/watchlist/weekreview/migrate/fundamentals/test/typecheck/build
├── tsconfig.json           # bundler resolution, strict, noEmit, includes ../lib/**/*
├── build.mjs               # esbuild bundle (bot, graph/runner, graph/worker, services/{portfolio,fundamentals,weekReview}, db/migrate)
└── src/
    ├── db/db.ts            # Postgres data layer (node-postgres pool over DATABASE_URL)
    ├── db/migrate.ts       # startup migration runner (advisory-locked, refuses to bootstrap)
    ├── providers/
    │   ├── market.ts       # yahoo-finance2 stock fetch (price, fundamentals, P&L)
    │   ├── finnhub.ts      # Finnhub REST fallback provider
    │   ├── cermati.ts      # Gold GraphQL + Fund NAV REST (Cermati)
    │   └── ksei.ts         # Bond coupon schedule + new-securities registrations (HTML scrape) + coupon from reg PDF (unpdf)
    ├── ai/
    │   ├── llm.ts          # Vercel AI SDK primary/fallback chain (Ollama or any OpenAI-compatible gateway)
    │   ├── prompts.ts      # Portfolio-analysis prompt builder
    │   ├── scores.ts       # Deterministic analyst sub-scores (no LLM)
    │   ├── personas.ts     # 12 investor personas (prompt + JSON verdict parsing)
    │   └── consensus.ts    # Persona-vote aggregation → recommendation keyword
    ├── utils/mapPool.ts    # Shared bounded-concurrency helper (portfolio + fundamentals)
    ├── config/settings.ts  # Overlays app_settings rows onto process.env (boot + every 60s)
    ├── services/
    │   ├── fundamentals.ts # Daily key-stats / financials / splits sweep
    │   ├── portfolio.ts    # Portfolio + watchlist pipeline CLI entry
    │   ├── news.ts         # RSS fetch + LLM sentiment
    │   ├── watchlist.ts    # Watchlist CRUD (loadWatchlist, add, remove)
    │   ├── gold.ts         # Gold refresh + holdings valuation
    │   ├── funds.ts        # Fund NAV refresh + holdings valuation
    │   ├── bonds.ts        # Bond holdings + coupon schedule sync
    │   └── deepRun.ts      # Multi-agent deep run: enqueue + persona/consensus job handlers
    ├── telegram/
    │   ├── client.ts       # sendTelegram, chunkText (HTML, retry)
    │   └── alerts.ts       # evaluateAlert (deduplication)
    ├── bot/bot.ts          # grammy Telegram bot (all commands)
    └── graph/
        ├── state.ts        # Session, SignalType, OrchestratorState, AnalysisState
        ├── session.ts      # IDX market session detection (WIB time)
        ├── schedule.ts     # Pure: which clock-driven daily/weekly jobs are due, and their claim keys
        ├── signals.ts      # Signal detection (price move, volume spike)
        ├── analysis.ts     # runAnalysis(target: tickers | watchlist) → pipelines
        ├── orchestrator.ts # runCycle(): session → prices → signals → route → analyze
        ├── runner.ts       # Long-running entry point (SIGTERM-aware)
        └── worker.ts       # Deep-run queue worker (claims analysis_jobs, SIGTERM-aware)
lib/                        # Shared TypeScript (imported by both app/ and web/)
├── types.ts                # Postgres row interfaces — the only place a row shape is written; web/lib/types.ts derives from it
├── format.ts               # Utility functions (fmtIdr, calcPnl, normalizeTicker, …)
└── settings.ts             # Runtime-editable settings whitelist: keys, types, defaults, help text, validation
db/                         # SQL assets for the Postgres DB (not imported at runtime)
├── schema.sql              # consolidated snapshot = migrations 001–039 (SCHEMA_BASELINE '039'); no RLS
├── migrations/             # incremental changes (040+), applied automatically at startup by app/src/db/migrate.ts
├── imports/                # one-off data-import SQL, gitignored (Stockbit history)
└── seed.sql                # static bootstrap snapshot (optional, hand-edited)
web/                        # Next.js + Tailwind frontend (App Router)
├── app/                    # routes: / (dashboard), /stocks, /news, /gold, /funds, /bonds, /reviews, /settings, /login,
│                           #         /api/auth/[...nextauth], /api/weekly-reviews/latest, /mcp (read-only MCP server, lib/mcp.ts)
├── components/             # Nav, MetricCard, RecommendationBadge, *Client, TickerDetail,
│                           #      DetailTabs, KeyStats, FinancialsTable, CorporateActions
├── lib/                    # format.ts, types.ts, db.ts (pg pool), auth.ts (NextAuth), env.ts,
│                           #      tabs.ts + keystats.ts (pure logic, .test.ts siblings)
└── proxy.ts                # Next 16 "proxy" (was middleware): auth/session gate
docker/                     # Docker-related files
├── Dockerfile.app          # Node 24 multi-stage build (deps → builder → runner)
├── Dockerfile.web          # Next.js multi-stage build (build context: repo root)
└── docker-compose.yml      # folionix-db (postgres:18-alpine) / -graph / -bot / -worker / -web
data/                       # Runtime data (gitignored) — Postgres is the source of truth
```

## Knowledge bundle
Data model, sources, and pipeline context live in `knowledge/` (OKF v0.2).
Read `knowledge/index.md` first and traverse from there before reasoning
about schema, data sources, or metric definitions.

## Running Locally

```bash
# Backend setup
cd app && pnpm install

# Run full portfolio analysis
pnpm portfolio

# Price-only refresh (fill snapshots so dashboard prices aren't null)
pnpm prices
pnpm prices BBCA TLKM   # specific tickers

# Watchlist analysis
pnpm watchlist

# Weekly review (all-asset WoW, allocation, activity, upcoming events, AI self-review + handover doc; --no-send skips email/Telegram)
pnpm weekreview
pnpm weekreview --no-send

# Telegram bot (long-polling)
pnpm bot

# Orchestrator (long-running, signal-aware)
pnpm graph

# Multi-agent analysis worker (drains analysis_jobs; --enqueue seeds a deep run)
pnpm worker
pnpm worker --enqueue BBCA

# Next.js dashboard
cd web && pnpm install && pnpm dev    # http://localhost:3000

# Peer valuation: IDX classification → peer groups → watchlist `peer` rows → own-history multiples → valuations (also weekly, ≥ 19:00 WIB)
pnpm peers

# Refresh key stats, quarterly financials and splits (also runs daily at 18:00 WIB)
pnpm fundamentals
pnpm fundamentals BBCA BSSR

# Apply pending migrations by hand (also runs automatically at service startup)
pnpm migrate
pnpm migrate --check   # report pending, exit 1, apply nothing

# Tests + typecheck
cd app && pnpm test
cd app && pnpm typecheck

# Build production bundles
cd app && pnpm build
```

## Docker

Services in `docker/docker-compose.yml`: `folionix-db` (`postgres:18-alpine`, `pgdata` volume at `/var/lib/postgresql` — a 17 volume cannot be reused, dump/restore; port bound to 127.0.0.1), `folionix-graph` (orchestrator), `folionix-bot` (Telegram), `folionix-worker` (multi-agent analysis-job worker), `folionix-web` (Next.js on 3000). Postgres is vendored into this compose file — bootstrap it per `knowledge/runbooks/postgres-foundation.md`. All share `.env`.

```bash
docker compose -f docker/docker-compose.yml up -d
docker compose -f docker/docker-compose.yml logs -f folionix-graph
```

`folionix-bot`/`folionix-graph` reach host Ollama via `extra_hosts: ollama-host:host-gateway`. Pin a specific deploy with `FOLIONIX_TAG=<sha8> docker compose -f docker/docker-compose.yml up -d` (CI pushes sha-tagged images alongside `:latest`; default is `latest`).
Telegram alerts: one per pipeline. Every Woodpecker workflow ends with a `result` step (writes a result line to the shared volume `woodpecker-notify`); `ok.yaml` runs only when all of them passed, and `notify.yaml` runs last and sends one message (global secrets `telegram_token`, `telegram_chat_id`, `telegram_thread_id`; no image filter, which Woodpecker applies only to plugin steps; `failure: ignore`, so a Telegram outage never fails a build). A new workflow needs a `result` step, an entry in `depends_on` of `ok.yaml` and `notify.yaml`, and its triggers in `ok.yaml`.

CI/CD: Woodpecker on the tower (`http://ci.turing.lan`; GitHub Actions removed 2026-12-16; tower off 20:00–07:00, Dependabot at 09:00 WIB) — `.woodpecker/app.yaml` and `.woodpecker/web.yaml`, each with its own path filter; repo needs Trusted → Volumes + global secret `ghcr_token` — builds/pushes two multi-arch (`linux/amd64`, `linux/arm64`) images to GHCR (Docker Hub `marvellooni/*` until 2026-12-16), gated on tsc + eslint + vitest (against a Postgres 18 service: `schema.sql` + every migration applied, then `migrate --check`, plus the `*.integration.test.ts` live-DB tests) + web tsc/eslint/test/build: the Node image `ghcr.io/marvello/folionix-app` (from `docker/Dockerfile.app`, build context: repo root) and the Next.js web image `ghcr.io/marvello/folionix-web` (from `docker/Dockerfile.web`; `NEXT_PUBLIC_*` are read at runtime via `window.__ENV` injection, not baked at build). Both arches build on the tower (arm64 under QEMU) with the host's buildx cache and push `:latest` + `:<sha8>` in one step after the tests pass. This is a **pnpm 12 workspace** (`pnpm-workspace.yaml`: packages app/web/lib, security `overrides`, `allowBuilds`; root `package.json` pins `packageManager`; `pnpm-lock.yaml` at the root is the only lockfile; web depends on `@folionix/lib` as `workspace:*`). Both Dockerfiles install pnpm from that pin and copy every workspace `package.json` before installing (a frozen install needs all importers). `docker/Dockerfile.app`: deps stage runs `pnpm deploy --filter folionix-app --prod /out` — a self-contained prod `node_modules` the runner copies (esbuild bundles with `packages: 'external'`, so every runtime dep must be in it); builder stage installs app with dev deps and runs `node build.mjs` — keep dependency edits in `app/package.json` and don't reorder those steps. `docker/Dockerfile.web`: `pnpm install --filter web...` then the Next standalone build (its pnpm symlinks are relative, so COPY keeps them working).

## Architecture

```
app/src/services/portfolio.ts  →  yahoo-finance2 → Vercel AI SDK LLM → Telegram alerts
app/src/graph/runner.ts        →  orchestrator loop (session-aware, signal-driven; daily jobs latched in scheduled_runs)
app/src/services/gold.ts       →  cermati GraphQL → gold_snapshots
app/src/services/funds.ts      →  cermati NAV REST → fund_catalog + fund_snapshots
app/src/services/bonds.ts      →  par value (no provider; principal entered manually, web-only)
app/src/services/fundamentals.ts → yahoo quoteSummary + chart → stock_key_stats + stock_financials + corporate_actions
app/src/services/weekReview.ts →  weekly review (lib/aggregate WoW + allocation + activity + coming up + rec ledger + LLM self-critique) → weekly_reviews + email + Telegram
app/src/graph/worker.ts        →  multi-agent deep runs (analysis_jobs queue → persona LLM calls → consensus → llm_analyses + Telegram)
       ↓ (saves)
     app/src/db/db.ts  ←→  Postgres (node-postgres pool, raw SQL) via DATABASE_URL
       ↑ (reads)
     app/src/bot/bot.ts  ←→  Telegram commands (grammy; /status, /add (records a BUY), /remove (hides), /update (retired), /analyze, /wadd, /wremove, /wlist, /gadd, /glist, /gremove, /gprice, /flist, /fxrefresh, /blist, /weekreview)
     web/               ←→  Next.js dashboard reads/writes Postgres directly (its own pg pool)
```

- **app/src/services/portfolio.ts**: Portfolio pipeline entry (`runPortfolioPipeline`), watchlist pipeline (`runWatchlistPipeline`), price-only refresh (`runPriceRefresh`, which always adds `^JKSE` on a full refresh — the IHSG benchmark for accuracy scoring and relative strength; the watchlist pipeline skips held tickers so a stock never gets both a position verdict and a watch-only MONITOR). Fans out per ticker through providers/market → ai/llm → sends Telegram alerts via telegram/client. Each pipeline run feeds `services/analysisHealth.ts`; a WIB day with ≥ 5 failed analyses and none saved sends one Telegram alert (claimed as `scheduled_runs('analysis-down-alert', <day>)`, so restarts don't repeat it).
- **app/src/providers/market.ts**: `fetchStock` — per-ticker snapshot (price, day change, 52w range, fundamentals, P&L) via yahoo-finance2, with DB snapshot caching.
- **app/src/ai/llm.ts**: Vercel AI SDK (`streamText`, not `generateText` — gateways answer SSE even for non-streamed calls) primary/fallback chain. Both backends (`LLM_BACKEND` = `ollama`, or `openai` for any OpenAI-compatible gateway) go through `@ai-sdk/openai` `createOpenAI(...).chat()` (not `ollama-ai-provider`, which ai>=5 doesn't support). Exports `callLlm`, `extractRecommendation`, `cleanForTelegram`, `extractJson`.
- **app/src/ai/prompts.ts**: `buildPrompt` — portfolio-analysis prompt builder (`depth`: LIGHT/FULL/DEEP), WIB session context via `detectSession()`. Output template ends with a mandatory `REKOMENDASI: <keyword>` line (what `extractRecommendation` reads). Held positions get action sizing vs the Rp 1jt threshold; watchlist tickers get a pure entry signal (BUY/MONITOR/HOLD) with no threshold. Holdings also get a PEERS block (`computePeerStrength` → `peerStrength`: 20-trading-day return vs the `stock_peers` median + rank); a holding more than `LAGGARD_GAP_PP` (5pp) behind its peers may not get a plain HOLD unless the VALUATION line shows it cheaper than peers. FUNDAMENTALS (FULL/DEEP) also carries `stock_key_stats`: ROE, margins, EPS, debt vs cash, growth — missing values are left out, never "N/A". Optional TECHNICALS block from **app/src/ai/indicators.ts** (SMA20/50, RSI14, 1W momentum, volume vs 20d avg, IHSG relative strength — all computed from our own `stock_snapshots` history, no external provider).
- **app/src/providers/finnhub.ts**: Best-effort Finnhub REST fallback; disabled when `FINNHUB_API_KEY` unset. Caveat: USD prices, not IDR.
- **app/src/db/db.ts**: Postgres data layer — a `node-postgres` pool over `DATABASE_URL`, raw parameterised SQL through a local `q()` helper. Date/timestamp OIDs (1082/1114/1184) are parsed as ISO strings so callers can `.slice()` and compare them. Tables: `stock_snapshots`, `llm_analyses`, `news_cache`, `news_sentiments`, `stock_transactions`, `portfolio_positions`, `stock_dividends`, `watchlist`, `gold_purchases`, `gold_snapshots`, `fund_catalog`, `fund_snapshots`, `fund_purchases`, `fund_distributions`, `bond_holdings`, `bond_registrations`, `weekly_reviews`, `analysis_jobs`, `persona_analyses`, `stock_key_stats`, `stock_financials`, `corporate_actions`; views `latest_snapshots`/`latest_analyses`/`latest_gold_prices`/`latest_fund_navs`/`fund_product_summary`/`corporate_actions_all`; RPC `recommendation_accuracy`, `claim_analysis_job` (atomic `FOR UPDATE SKIP LOCKED` job claim). Stocks are now transaction-backed: `stock_transactions` is the source of truth (BUY/SELL ledger); `portfolio_positions` (avg_price, lots, `realized_pnl`) is a derived cache recomputed by statement-level triggers (once per affected ticker per statement, advisory-locked per ticker) — never write it directly. Ledger money/quantity columns are `numeric` (migration 046); both pg pools parse numeric (OID 1700) to JS numbers. `gold_purchases`/`fund_purchases` carry a `side` (BUY default | SELL); holdings are netted buys − sells.
- **app/src/bot/bot.ts**: grammy Telegram bot with chat ID whitelisting. All 16 commands. `/add`/`/wadd` call `runPriceRefresh` after adding.
- **web/**: Next.js + Tailwind dashboard (App Router). The stock detail page is tabbed — Overview (Key Stats), Analysis, Financials, Actions, History — with tab state in `?tab=` searchParams so it stays an async Server Component and each render queries only the active tab's tables. Dashboard, Stocks and Bonds share a period filter (`components/YearFilter.tsx` + `web/lib/period.ts`: last 3 WIB years + All time; dashboard via `?period=`). Only flows follow it (income, fees, realized); net worth and unrealized P&L are always as of now. Per-year realized: `aggregatePortfolio({ realizedScope })` — stocks re-fold `stock_transactions` with `stockRealizedSells` (lib/ledger.ts, mirrors the `recompute_stock_position()` trigger incl. fees), gold/funds sum `foldWeightedAvg().sells` in the period; All time reads `portfolio_positions.realized_pnl`. Pure tab and stat-group logic lives in `web/lib/tabs.ts` and `web/lib/keystats.ts` with `.test.ts` siblings, because `web/vitest.config.ts` runs `environment: "node"` with no jsdom. `web/lib/format.ts` holds web-only display helpers; shared logic (`sanitizeHtml`, `escapeHtml`, `calcPnl`, …) is imported from `@folionix/lib` — don't re-implement it in web. Every Server Action in `web/app/actions.ts` calls `requireSession()` and validates its input server-side (`proxy.ts` is not a security boundary for actions). Pages: Dashboard, Portfolio (+CRUD), Watchlist (+CRUD), News, Gold (+CRUD, holdings valued at venue sell-back price), Funds (+CRUD, add via `fund_catalog` autocomplete search, holdings valued at latest NAV), Bonds (+CRUD, valued at par/principal), Reviews (read-only weekly-review reports rendered from markdown, with copy-to-clipboard handover doc), Settings (runtime tunables from `app_settings`: compact searchable list in 7 sections (`SETTING_GROUPS` in `lib/settings.ts`, display order + intro) with a sticky section nav (side on lg, chip row on mobile, scroll-spy) and a "Changed only" filter; each setting's explanation lives in its edit dialog, which validates via `lib/settings.ts`). Reads/writes Postgres directly through its own `pg` pool (`web/lib/db.ts`); there is no backend API in the path. Login is email + password via NextAuth Credentials + bcrypt against `public.users` (`web/lib/auth.ts`, JWT sessions), gated by `web/proxy.ts`; there is no public sign-up. Optional **Authentik SSO** (Auth.js `authentik` provider, on only when `AUTH_AUTHENTIK_ISSUER` is set): `web/lib/oidcUser.ts` binds Authentik's `iss#sub` to a `users` row (`users.oidc_subject`, migration 052) on the first login with a *verified* matching email, then matches only on that subject; it refuses anything else (SSO never creates accounts); the `jwt` callback gives the SSO session the DB user id (or returns null), so both login types produce the same session. Sessions last 7 days; ops (sign-everyone-out, add user, rebind SSO) in `knowledge/runbooks/auth.md`.
- **app/src/services/fundamentals.ts**: `refreshFundamentals` — daily sweep over held + watchlist tickers through `utils/mapPool`, writing `stock_key_stats`, `stock_financials` and `corporate_actions` (SPLIT). Per-ticker failures are recorded and skipped, never fatal. Scheduled at `FUNDAMENTALS_HOUR_WIB` (18:00 WIB) by the graph runner; manual via `pnpm fundamentals`. **Currency caveat**: yahoo quotes IDX prices in IDR but reports `bookValue` in the issuer's financial currency, so `price_to_book` goes through `correctPriceToBook` and `book_value` is converted with the fx rate (BSSR's raw P/B is 48,529 against a true ~3.0). `trailing_eps`/`forward_eps` are already in the quote currency and are NOT converted. Same trap in `fetchDividendAmount` (dividend-schedule fallback when IDX gives no amount): `trailingAnnualDividendRate` is in the financial currency (AADI: USD) and is converted to IDR.
- **Peer valuation** (`app/src/services/peers.ts`, `app/src/ai/valuation.ts`, migration 049): the official IDX-IC classification for every listing (`providers/idx.ts fetchClassifications` — IDX `/primary/ListedCompany/GetCompanyProfiles`; the `/support/...` stock-screener API is behind a Cloudflare JS challenge) → `stock_classification`. Each **holding** gets peers = same sub-industry (industry when < 3), top 8 by market cap → `stock_peers`; peers are added to the watchlist as kind `peer` with a reason ("Peer of BBCA, BMRI · Bank") and get **full watchlist treatment**; the refresh only ever touches `peer` rows, skips held tickers, and the UI can promote a peer to `user`. Valuation is a pure 3-way comparison on the sector-appropriate multiple (Keuangan P/B↔ROE; consumer/health P/E↔earnings growth; infra/transport/industrials EV/EBITDA↔EBITDA margin; energy/basic materials EV/EBITDA on 4-yr avg EBITDA↔net debt/EBITDA; tech or loss-making P/S↔revenue growth; property P/B↔dividend yield): vs peer median (±15% on par, ≥ 3 peers), quality metric vs peers (does it justify the gap), vs own 4-yr average (`stock_annual_multiples`, yahoo annuals + year-end price). All money fx-corrected to IDR in code (yahoo's own EV/EBITDA is wrong for USD reporters). Result → `stock_valuation` (summary + jsonb), read by the analysis prompt (VALUATION block; DEEP restores a grounded Sector Comparison), persona prompts, the relative valuation sub-score, and the holdings table's Peers row. Weekly refresh claims `scheduled_runs('peer-refresh', <week Monday>)` at ≥ 19:00 WIB and releases the claim on failure (`releaseScheduledRun`), so a one-off IDX error retries next cycle instead of leaving `stock_classification` a week stale; valuations are recomputed daily after the 18:00 fundamentals sweep.
- **app/src/services/watchlist.ts**: `loadWatchlist`, `addToWatchlist`, `removeFromWatchlist`; splits user vs ai_suggested rows.
- **lib/format.ts**: Shared helpers (fmtIdr, fmtCap, calcPnl, pnlIcon, normalizeTicker, valueHolding, sanitizeHtml, WIB).
- **app/src/graph/**: plain-TypeScript orchestrator (LangGraph removed — it was a straight line with one branch). `runCycle(state)`: session detection (`tradingSession`: clock-based `detectSession`; dates in the `MARKET_HOLIDAYS` runtime setting are CLOSED all day; any other weekday session counts as open only once IHSG's yahoo `regularMarketTime` is today WIB, so unlisted holidays are caught too; fails open when yahoo is down; also gates the runner's daily held baseline) → price refresh → signal check → routing → `runAnalysis` (spikes → those tickers, alerting; scheduled/session-boundary → watchlist, silent; held positions get the runner's daily silent baseline). Daily jobs (bonds, dividends, forex, fund NAVs, fundamentals, week review, retention, portfolio baseline) claim a `scheduled_runs` row first, so restarts never repeat them; when each is due is decided by the pure `scheduledJobs` (`graph/schedule.ts`). The idle sleep polls `price_refresh_requests` every 30s and wakes on SIGTERM. Runner and worker stamp a heartbeat file (`app/src/utils/heartbeat.ts`, `HEARTBEAT_FILE`, default `/tmp/folionix-heartbeat`) each loop; the k8s liveness probe / compose healthcheck runs `node dist/utils/heartbeat.js <maxAgeSec>` (runner 3600, worker 1800). Web exposes `/api/health` (DB ping) for probes. Runs as long-running process with SIGTERM handling. Signal-aware, market-session-aware monitoring (ACTIVE_INTERVAL during market hours, IDLE_INTERVAL otherwise).
- **app/src/services/deepRun.ts** + **app/src/graph/worker.ts**: multi-agent deep runs (gated by `DEEP_RUNS_ENABLED`). MAJOR signals enqueue one run = N persona jobs + 1 consensus job (`analysis_jobs`, shared `run_id`; deterministic `ai/scores.ts` payload computed once at enqueue). The worker claims jobs via the `claim_analysis_job` RPC, runs persona LLM calls (`ai/personas.ts`, JSON verdicts → `persona_analyses`), then consensus (`ai/consensus.ts` decides the keyword deterministically; LLM renders prose) → `saveAnalysis` as `consensus:<model>` + spike Telegram alert. Enqueue failure falls back to the inline single-pass. Enqueue applies the same `worthReanalyzing` price-stability gate as the inline pass (`services/portfolio.ts`), so a stale or pinned MAJOR signal can't re-run personas at an unchanged price.
- **app/src/services/gold.ts**: `refreshGoldPrices` (cermati GraphQL → gold_snapshots; after writing, fires a Telegram alert per venue whose mid moved ≥ `GOLD_ALERT_PCT` since the previous pull via the pure `evaluateGoldAlert`), `listGoldHoldings` (valued at venue sell-back price). Re-exports `addGoldPurchase`/`deactivateGoldPurchase`.
- **app/src/services/funds.ts**: `refreshFundNavs` (cermati REST sweep → fund_catalog + fund_snapshots), `listFundHoldings` (valued at latest NAV via `latest_fund_navs` view). Mutations are web-only.
- **app/src/services/bonds.ts**: `listBondHoldings` (valued at par, days to maturity computed), `syncBondCouponSchedules` (KSEI HTML scrape for SR/ORI/SBR/ST series), `recordCouponPayment`, `checkNewBondRegistrations` (twice-daily 09:00+15:00 WIB: scrapes KSEI new-securities registrations via `providers/ksei` `fetchNewSecurities`, reads each new corporate bond/sukuk/NCD's top coupon from its registration PDF via `fetchCoupon`+`unpdf`, and Telegram-alerts only when the coupon exceeds `BOND_ALERT_MIN_COUPON_PCT`, or flags "coupon unknown" when the PDF can't be parsed; dedup by KSEI ref no in `bond_registrations`, first run seeds silently). Mutations are web-only.
- **app/src/services/weekReview.ts**: `runWeekReview` — weekly retrospective (all assets WoW via shared `lib/aggregate.ts` incl. gold price / fund NAV per-unit moves; allocation & concentration — class share of net worth, top-5 holdings, ⚠️ above 60% class / 20% single holding except sovereign bonds (`series_type` ≠ CORP), per-holding values via `aggregatePortfolio` on that holding's rows; activity — trades, income received, fees by WIB day in (weekStart, weekEnd]; coming up — held-ticker dividend ex/pay dates + bond coupons in 14 days, maturities in 90; recommendation ledger + `recommendation_accuracy` RPC (one rec per ticker per WIB week over 90 days, at 3/10/20-day horizons, next to always-HOLD and momentum baselines — migration 055), local-LLM self-critique, external-LLM handover doc) saved to `weekly_reviews`, emailed via Brevo (`services/email.ts`) and pinged to Telegram. Scheduled Saturday ≥ 09:00 WIB by the graph runner; manual via `/weekreview` bot command or `pnpm weekreview`.
- **lib/aggregate.ts**: `aggregatePortfolio` — pure portfolio-wide aggregation (net worth, capital, income, fees, total return, per-product summary) shared by the web dashboard and the week review. Root `lib/` is the `@folionix/lib` workspace package; web imports it directly (`import { aggregatePortfolio } from "@folionix/lib"`).

## Key Configuration

- **Postgres**: source of truth for positions (`portfolio_positions`) and watchlist (`watchlist`, kind = user | ai_suggested | peer). Managed via the bot (`/add`, `/wadd`, …) and web UI. 1 lot = 100 shares. `db/seed.sql` is an optional static bootstrap. The DB runs as the `folionix-db` compose service (`postgres:18-alpine`, `pgdata` volume); app services connect as the DB owner, prod web as `folionix_web` (migration 053).
- **Runtime settings (`app_settings`, migration 051)**: the keys listed in `lib/settings.ts` (`SIGNAL_*`, `SEND_TELEGRAM`, `GOLD_ALERT_PCT`, `BOND_ALERT_MIN_COUPON_PCT`, `REC_*`, `PERSONAS`, `DEEP_RUNS_ENABLED`, `CONSENSUS_MIN_PERSONAS`, `LLM_MODEL`, `LLM_FALLBACK_MODEL`, `GRAPH_ANALYSIS_INTERVAL`, `CACHE_MINUTES`, `GOLD_REFRESH_HOURS`, `FUNDAMENTALS_HOUR_WIB`, `BOND_REG_CHECK_HOURS_WIB`, `MARKET_HOLIDAYS` — comma list of YYYY-MM-DD or `none`, parsed by `parseHolidays`) are editable on the web `/settings` page. Precedence: DB row > `.env` > code default. `app/src/config/settings.ts` overlays valid rows onto `process.env` in runner/worker/bot at boot and every 60s (deleting a row restores the boot `.env` value); one-shot CLIs don't sync. Therefore **read these keys per call, never into a module-level const** (it would freeze at boot). Adding a key = add it to `SETTINGS` with a plain-language `help` (+ `example`); never add secrets/URLs/tokens. Server Actions return `{ error }` instead of throwing for anything the user can get wrong (settings validation, overselling stock/gold/funds) because prod Next.js masks thrown messages; clients rethrow it with `orThrow` (`web/lib/actionResult.ts`) so the dialog shows it.
- **.env**: `DATABASE_URL` (Postgres connection string — read by both `app/` and `web/`; there are no separate backend/frontend DB creds), `AUTH_SECRET` + `AUTH_URL` (NextAuth), optional `AUTH_AUTHENTIK_ID` / `AUTH_AUTHENTIK_SECRET` / `AUTH_AUTHENTIK_ISSUER` (Authentik SSO; issuer `https://auth.velinlovewithmar.com/application/o/folionix/`), `FOLIONIX_WEB_URL` + `AIREVIEW_API_TOKEN` (the `/aireview` local command curls the deployed web app because the DB is not reachable from a dev machine), `LLM_BACKEND`, `LLM_MODEL`, `LLM_API_BASE`, `LLM_API_KEY`, `LLM_NUM_PREDICT` (max output tokens; context window is server-side — `OLLAMA_CONTEXT_LENGTH`/Modelfile, not an app var), plus optional fallback `LLM_FALLBACK_BACKEND`/`LLM_FALLBACK_MODEL`/`LLM_FALLBACK_API_BASE`/`LLM_FALLBACK_API_KEY` (each defaults to the primary's value) (legacy `OLLAMA_URL`/`OLLAMA_MODEL`/`OLLAMA_NUM_PREDICT` still read as fallbacks), `TELEGRAM_TOKEN`, `TELEGRAM_CHAT_ID`, optional `TELEGRAM_ALERT_CHAT_ID` + `TELEGRAM_ALERT_THREAD_ID` (send alerts to a group / forum topic; unset = alerts go to `TELEGRAM_CHAT_ID`), `CACHE_MINUTES`, `SEND_TELEGRAM`, `SIGNAL_PRICE_MINOR`, `SIGNAL_PRICE_MAJOR`, `SIGNAL_VOLUME_MINOR`, `SIGNAL_VOLUME_MAJOR`, `SIGNAL_COOLDOWN_MIN`, `GRAPH_ACTIVE_INTERVAL`/`GRAPH_IDLE_INTERVAL` (runner loop sleep, in minutes), `GRAPH_ANALYSIS_INTERVAL` (scheduled analysis cadence, minutes, default 30), `GOLD_REFRESH_HOURS` (gold price refresh cadence, hours, default 3 — independent of the daily 17:00 WIB fund NAV sweep), `GOLD_ALERT_PCT` (Telegram alert when a venue's mid price moves at least this % since the previous pull, default 3; sent from `refreshGoldPrices` right after snapshots are written, gated by `SEND_TELEGRAM`), `BOND_ALERT_MIN_COUPON_PCT` (alert on a newly-registered corporate bond only when its top tranche coupon exceeds this %, default 9), `BOND_REG_CHECK_HOURS_WIB` (WIB hours to run the new-bond registration check, comma list, default `9,15`), `REC_STABILITY_PCT` (skip re-analysis while price has moved less than this % since the price the last recommendation was made at, default 2), `REC_MAX_AGE_HOURS` (force a refresh once the last call is older than this even if price never moved, default 72), `FUNDAMENTALS_HOUR_WIB` (hour of the daily fundamentals sweep, default 18; 0 is a valid hour, and a non-numeric value falls back to 18 with a console warning), `PROVIDER_CONCURRENCY` (bounded fan-out for provider fetches, default 4 - read by both `services/portfolio.ts` and `services/fundamentals.ts`), `FINNHUB_API_KEY` (optional fallback), `FINNHUB_BASE_URL`, `CERMATI_GRAPHQL_URL` (Cermati gold-price GraphQL endpoint), `CERMATI_COOKIE` (optional fallback auth), `CERMATI_MF_URL` (optional; Cermati mutual-fund products REST endpoint, defaults to `https://invest.cermati.com/api/v2/mutual-funds/products`), `SMTP_HOST`/`SMTP_PORT`/`SMTP_USER`/`SMTP_PASS`/`EMAIL_FROM`/`EMAIL_TO` (weekly-review email via Brevo SMTP; alternates `SMTP_SERVER`/`SMTP_USERNAME`/`SMPT_USERNAME`/`SMTP_PASSWORD` also read; email skipped when unset), `DEEP_RUNS_ENABLED` (default false — MAJOR signals enqueue multi-agent deep runs instead of the inline single pass), `PERSONAS` (enabled investor personas — comma list of names, a number = first N of a style-balanced order, or `all`; default the balanced six: buffett, burry, lynch, druckenmiller, graham, wood), `WORKER_POLL_SEC` (worker idle poll, default 10), `WORKER_MAX_ATTEMPTS` (job retries, default 3), `CONSENSUS_MIN_PERSONAS` (default half of enabled), `DEEP_RUN_STALE_MIN` (periodic sweep for stuck running jobs, default 120; at boot every running job is requeued), `LLM_TIMEOUT_MS` (per-call total, default 180000) / `LLM_CHUNK_TIMEOUT_MS` (stream stall, default 60000), `RETENTION_DAYS` (opt-in history thinning, unset = keep everything), `AIREVIEW_API_TOKEN` (also passed to `folionix-web` in compose), `MCP_API_TOKEN` (web: bearer token for the read-only MCP server at `/mcp`; unset = 503), `BCRYPT_ROUNDS` (web: cost of the dummy hash used for unknown emails, default 12)
- Tickers are stored everywhere as the yahoo symbol (`BBCA.JK`, `^JKSE` for IHSG) via `normalizeTicker` — snapshots, analyses, positions, transactions, watchlist, news, dividends (migration `024_ticker_yahoo_symbol.sql`; future-proofs non-IDX markets). UI/Telegram strip the suffix for display via `displayTicker`; URLs carry the plain code
- All timestamps stored UTC, displayed in WIB (Asia/Jakarta, UTC+7)
- Local TypeScript imports are extensionless or `.js` (bundler resolution; esbuild bundles app, `lib/` included)

## Conventions

- Snake_case for DB column names; camelCase for TypeScript variables
- Section separators: `// ── SECTION NAME ──`
- All code, comments, prompts, and user-facing strings in English (the Google News search query keeps the Indonesian term `saham` to fetch local-market news)
- Telegram messages use HTML formatting, not Markdown
- P&L status emoji: 🟢 PROFIT, ⚪ BREAKEVEN, 🟡 SMALL LOSS, 🔴 LOSS
- All persistent data lives in Postgres (no local JSON/SQLite source of truth)
- Web CRUD (every add/edit) opens a centered modal dialog via `web/components/Modal.tsx`, never an inline form between rows (see `knowledge/design.md` → Components → Dialogs)
- Migrations are tracked in `public.schema_migrations` (version, name, applied_at, checksum). Every new file in `db/migrations/` **must end** with `insert into public.schema_migrations (version, name) values ('NNN', 'NNN_name') on conflict do nothing;` and must **not** contain its own BEGIN/COMMIT (the runner rejects it). Pending migrations are applied automatically at startup by `app/src/db/migrate.ts` — `runPendingMigrations()` runs before `bot.ts`, `runner.ts` and `worker.ts` begin work, applying missing files in numeric order, each in its own transaction with `lock_timeout 10s`, under a `pg_advisory_lock` so the three services can start together (the migrator session disables the pool's 30s `statement_timeout`). A failing migration rolls back and the process exits non-zero. Run it by hand with `pnpm migrate`, or `pnpm migrate --check` (reports pending **and applied files edited since they ran** — sha256 checksums — and exits 1 on either; CI runs it). Never edit an applied migration: the edit never runs; add a new one. The runner **never bootstraps**: an absent `schema_migrations` is a hard error. `db/schema.sql` is the consolidated snapshot of 001–039 and registers all of them; `SCHEMA_BASELINE` (`'039'`) is the highest migration in every live database, the runner never executes anything at or below it, and files up to it were removed from `db/migrations/` (2026-10-06, after confirming every live ledger complete) — they live in git history. Bump `SCHEMA_BASELINE` only when a migration is in every live database **and** folded into `schema.sql`.

## Security

- Docker runs as non-root (`appuser`)
- Never expose internal errors/stack traces to users — log internally, show generic message
- Ticker inputs: bot `^[A-Z0-9]{1,7}$`; server actions accept stored symbols `^(\^JKSE|[A-Z0-9]{1,7}\.JK)$`
- No RLS (dropped in migration 035). Auth is enforced by NextAuth + `web/proxy.ts`. App services connect as the DB owner (they run migrations); in prod web connects as `folionix_web` (migration 053: DML only, no DDL — runbook `knowledge/runbooks/web-db-role.md`). Keep `DATABASE_URL` off the client
- Telegram HTML: interpolate user/DB text through `escapeHtml`; LLM output only through `sanitizeHtml` (bare b/i/u/s/code/pre, never attributes). `sendTelegram` returns whether delivery succeeded — persist that, not intent.
- Login (`web/lib/auth.ts`): per-email + per-IP throttle (`web/lib/loginThrottle.ts`), constant-time unknown-email path, failures logged. `tryAttempt` checks and counts the attempt synchronously **before** any await (concurrent logins can't all slip past the lock); success clears only the email key. The per-IP key exists only when `cf-connecting-ip` is present (`loginKeys`) — never a shared "unknown" bucket.
- Telegram bot accepts commands only from a **private** chat whose id is `TELEGRAM_CHAT_ID`.
- Web CSP: per-request nonce set in `web/proxy.ts` (`script-src 'nonce-…' 'strict-dynamic'`); the root layout reads `x-nonce` for its inline `window.__ENV` script — any new inline `<script>` must take that nonce. The proxy matcher excludes only `_next/*`, `favicon.ico`, `icon.svg`, `logo/` — never a generic file-extension pattern (it would let `/anything.png` skip auth).
- Third-party URLs: scraped/redirected URLs are fetched only via `app/src/utils/http.ts` `fetchPublicText` (public IPs only, every redirect re-checked, byte cap); KSEI bodies capped (`readCapped*`), PDF links must be on `ksei.co.id`; RSS links must be `https://news.google.com`; `news_cache.url` stored only if http(s) and rendered through `safeHref`. Email markdown goes through `renderEmailHtml` (raw HTML escaped, http(s)/mailto links only, no images). `escapeHtml` also escapes `"` (safe in attributes).
- **MCP server (`web/app/mcp/route.ts` → `web/lib/mcp.ts`)**: read-only tools for AI clients (Claude Code, OpenCode) — `get_overview` (via `aggregatePortfolio`; its `totalInvested` is renamed `stockCost` in the output because it is stock cost only — whole-portfolio cost is `totalProductCost`), `list_stock_positions` (name/sector from `stock_classification`, not snapshots — snapshots stopped carrying them 2026-06), `list_stock_transactions`, `get_stock`, `list_watchlist` (name from `stock_classification`; sector = the row's own `sector` if set, else the classification's), `list_gold`, `list_funds`, `list_bonds`, `list_income`, `get_weekly_review`, `list_news`. Stateless Streamable HTTP (SDK `WebStandardStreamableHTTPServerTransport`, JSON responses), one server per request. Auth: static `MCP_API_TOKEN` bearer (single user; sha256 + `timingSafeEqual`), fails closed (503) when unset; bad tokens count against the `loginThrottle` per `cf-connecting-ip` key `mcp:<ip>` (requests without a token get 401 but are not counted); body ≤ 1 MiB. `/mcp` is a public path in `proxy.ts` — the route is its own gate. **Never add write tools**: `folionix_web` has DML, so read-only lives in the tool SQL. Tool descriptions mark news/analysis text as untrusted for the client model. Connect: `claude mcp add --transport http folionix <web>/mcp --header "Authorization: Bearer $MCP_API_TOKEN"`; OpenCode: `opencode.json` `mcp.folionix = { type: "remote", url, headers: { Authorization: "Bearer …" } }`.
- Consensus (deep run) recommendation is `decidedRec` from code — never parsed back out of model prose.
- CI: base images pinned by digest — Dockerfiles and the `docker-compose.yml` Postgres image bumped weekly by `.github/dependabot.yml` (Postgres majors ignored: they need dump/restore), which also groups npm minor/patch updates for the pnpm workspace (TypeScript and eslint majors ignored, see below); `.woodpecker/*.yaml` images (node, postgres, docker:cli — the publish step holds `ghcr_token`) are pinned too but bumped by hand (Dependabot does not read them; keep node in step with `docker/Dockerfile.app`).
- Untrusted text (RSS / scraped pages) enters prompts only fenced in `<news><article>` and marked untrusted (`services/news.ts`). Publisher pages (`providers/article.ts`) are read capped at 512 KB, scanned only up to `</head>`; `<meta>` attributes are read by a sticky, length-bounded attribute scanner (`metaTags`) — never an unbounded `[^>]+` regex over third-party HTML (was O(N²)).
- Secrets via `.env` only, never hardcoded; `DATABASE_URL` and `AUTH_SECRET` are server-side only — never expose them via `NEXT_PUBLIC_*`
- `pnpm audit`: pin vulnerable transitive deps in `pnpm-workspace.yaml` `overrides` (pnpm ignores package.json `overrides`), or `pnpm update <pkg>`. pnpm doesn't hoist, so the old npm ERESOLVE clash (app's `@eslint/js@10` vs web's eslint 9) is gone. Web stays on eslint 9 until `eslint-plugin-react` supports 10; TypeScript stays 5.x until `typescript-eslint` supports 7.
