-- Performance fix for the uptime stats views.
--
-- Migration 010 rewrote `website_uptime_stats` to aggregate raw
-- monitoring_logs directly at the website level (avoiding Simpson's
-- paradox in the per-route averaging). That was correct for accuracy
-- but expensive to execute: with 500+ routes per site checked every
-- 5 minutes (~144k log rows / day / site), the website-level GROUP BY
-- pushed past Supabase's default 8-second statement_timeout and the
-- view started returning Postgres error 57014 (query_canceled).
--
-- This migration restores the two-step aggregation pattern (per-route
-- view feeds into website view) WITHOUT giving up the weighted-aggregate
-- semantics. We expose raw `up_checks_24h` + `checks_24h` columns from
-- route_uptime_stats and have the website-level view sum those —
-- equivalent to recomputing from raw logs but with the heavy work
-- done once per route instead of once per website.

drop view if exists public.website_uptime_stats;
drop view if exists public.route_uptime_stats;

create view public.route_uptime_stats as
select
  r.id      as route_id,
  r.website_id,
  w.user_id,
  -- Raw counts — used by the website-level weighted rollup. Exposed so
  -- the website view can compute sum(up)/sum(total) instead of avg(%).
  sum(case when l.status = 'UP' then 1 else 0 end)::bigint as up_checks_24h,
  -- Legacy columns kept for direct callers (services/routes.ts ::
  -- getRouteStats reads this view's `uptime_24h` for per-route display).
  coalesce(
    round(
      100.0 * sum(case when l.status = 'UP' then 1 else 0 end)
            / nullif(count(l.id), 0),
      2
    ),
    0
  ) as uptime_24h,
  coalesce(
    round(avg(case when l.status = 'UP' then l.response_ms end))::int,
    0
  ) as avg_response_ms_24h,
  count(l.id)::bigint as checks_24h
from public.routes r
join public.websites w on w.id = r.website_id
left join public.monitoring_logs l
  on l.route_id = r.id and l.checked_at > now() - interval '24 hours'
group by r.id, r.website_id, w.user_id;

create view public.website_uptime_stats as
select
  w.id      as website_id,
  w.user_id,
  -- Weighted uptime: sum(UP across all routes) / sum(total across all routes).
  -- Mathematically identical to recomputing from raw logs at this level,
  -- but reads the per-route pre-aggregation so we touch each log row only
  -- once instead of twice.
  coalesce(
    round(
      100.0 * sum(s.up_checks_24h) / nullif(sum(s.checks_24h), 0),
      2
    ),
    0
  ) as uptime_24h,
  coalesce(round(avg(s.avg_response_ms_24h))::int, 0) as avg_response_ms_24h,
  coalesce(sum(s.checks_24h), 0)::bigint as checks_24h,
  count(distinct r.id) as route_count,
  count(distinct case
    when r.last_status = 'DOWN' and r.is_active then r.id
  end) as routes_down
from public.websites w
left join public.routes r on r.website_id = w.id
left join public.route_uptime_stats s on s.route_id = r.id
group by w.id, w.user_id;

notify pgrst, 'reload schema';
