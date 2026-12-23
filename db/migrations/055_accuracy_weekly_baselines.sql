-- 055: recommendation_accuracy — weekly sample + baselines.
-- * One rec per ticker per WIB week (the week's last), over `lookback_days`
--   (default 90), instead of the last 100 per-day recs. The old top-100 cut
--   took the newest recs, most of which had no price N days later yet, so the
--   scored sample collapsed to whichever two days happened to be old enough.
-- * Baselines scored on the same rows, so the model's rate has a yardstick:
--     hold_baseline_correct     — "always HOLD" under the HOLD-ish rule
--     momentum_baseline_correct — "the last `days_after` days continue":
--                                 up before → BUY, down before → SELL
-- * prior_change_pct = the ticker's move over the `days_after` days before the rec.
-- The signature changes (new arg + columns), so the old function is dropped.

drop function if exists public.recommendation_accuracy(integer, double precision);

create function public.recommendation_accuracy(
    days_after     integer default 3,
    hold_band_pct  double precision default 1.5,
    lookback_days  integer default 90
)
returns table (
    ticker                    varchar,
    recommendation            varchar,
    rec_class                 text,
    analysed_at               timestamptz,
    price_at_rec              double precision,
    price_after               double precision,
    days_after                integer,
    actual_change_pct         double precision,
    benchmark_change_pct      double precision,
    prior_change_pct          double precision,
    correct                   boolean,
    hold_baseline_correct     boolean,
    momentum_baseline_correct boolean
)
language sql
stable
set search_path = public
as $$
with weekly as (
    -- last non-empty recommendation per ticker per WIB week
    select distinct on (a.ticker, date_trunc('week', a.analysed_at at time zone 'Asia/Jakarta'))
           a.ticker, a.recommendation, a.analysed_at
    from public.llm_analyses a
    where a.recommendation is not null
      and a.recommendation not in ('UNKNOWN', '')
      and a.ticker <> '^JKSE'   -- the benchmark does not grade itself
      and a.analysed_at >= now() - make_interval(days => lookback_days)
      and a.analysed_at <= now() - make_interval(days => days_after)   -- old enough to score
    order by a.ticker,
             date_trunc('week', a.analysed_at at time zone 'Asia/Jakarta'),
             a.analysed_at desc
),
priced as (
    select
        r.ticker,
        r.recommendation,
        r.analysed_at,
        (select s.current_price from public.stock_snapshots s
          where s.ticker = r.ticker and s.fetched_at <= r.analysed_at and s.current_price is not null
          order by s.fetched_at desc limit 1) as price_at_rec,
        (select s.current_price from public.stock_snapshots s
          where s.ticker = r.ticker and s.fetched_at >= r.analysed_at + make_interval(days => days_after)
            and s.current_price is not null
          order by s.fetched_at asc limit 1) as price_after,
        (select s.current_price from public.stock_snapshots s
          where s.ticker = r.ticker and s.fetched_at <= r.analysed_at - make_interval(days => days_after)
            and s.current_price is not null
          order by s.fetched_at desc limit 1) as price_before,
        (select s.current_price from public.stock_snapshots s
          where s.ticker = '^JKSE' and s.fetched_at <= r.analysed_at and s.current_price is not null
          order by s.fetched_at desc limit 1) as bench_at_rec,
        (select s.current_price from public.stock_snapshots s
          where s.ticker = '^JKSE' and s.fetched_at >= r.analysed_at + make_interval(days => days_after)
            and s.current_price is not null
          order by s.fetched_at asc limit 1) as bench_after
    from weekly r
),
classified as (
    select
        p.*,
        case
            when p.recommendation in ('BUY','BUY SEKARANG','BELI','AVERAGE DOWN') then 'BUY-ISH'
            when p.recommendation in ('CUT LOSS','JUAL','TRIM','TAKE PROFIT')     then 'SELL-ISH'
            when p.recommendation in ('HOLD','TUNGGU','MONITOR')                  then 'HOLD-ISH'
        end as rec_class,
        ((p.price_after - p.price_at_rec) / p.price_at_rec) * 100 as move_pct,
        case
            when p.bench_at_rec is not null and p.bench_at_rec <> 0 and p.bench_after is not null
            then ((p.bench_after - p.bench_at_rec) / p.bench_at_rec) * 100
        end as bench_pct,
        case
            when p.price_before is not null and p.price_before <> 0
            then ((p.price_at_rec - p.price_before) / p.price_before) * 100
        end as prior_pct
    from priced p
    where p.price_at_rec is not null and p.price_at_rec <> 0
      and p.price_after is not null and p.price_after <> 0
),
judged as (
    select
        c.*,
        case
            when c.bench_pct is not null then abs(c.move_pct - c.bench_pct) < hold_band_pct
            else abs(c.move_pct) < 5   -- no benchmark bracketing the window
        end as hold_ok
    from classified c
)
select
    j.ticker,
    j.recommendation,
    j.rec_class,
    j.analysed_at,
    j.price_at_rec,
    j.price_after,
    days_after as days_after,
    round(j.move_pct::numeric, 2)::double precision  as actual_change_pct,
    round(j.bench_pct::numeric, 2)::double precision as benchmark_change_pct,
    round(j.prior_pct::numeric, 2)::double precision as prior_change_pct,
    case j.rec_class
        when 'BUY-ISH'  then j.move_pct > 0
        when 'SELL-ISH' then j.move_pct < 0
        when 'HOLD-ISH' then j.hold_ok
    end as correct,
    j.hold_ok as hold_baseline_correct,
    case
        when j.prior_pct > 0 then j.move_pct > 0
        when j.prior_pct < 0 then j.move_pct < 0
    end as momentum_baseline_correct   -- null when flat or no prior price
from judged j;
$$;

insert into public.schema_migrations (version, name) values ('055', '055_accuracy_weekly_baselines') on conflict do nothing;
