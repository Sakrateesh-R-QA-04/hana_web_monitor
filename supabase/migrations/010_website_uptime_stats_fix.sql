-- Fix `website_uptime_stats` so site-level uptime aggregates raw check
-- counts instead of averaging per-route percentages.
--
-- The original view computed:
--   uptime = avg(per-route uptime%)
-- This is Simpson's-paradox prone: routes with different check counts
-- (some added mid-window, some checked more frequently) drag the average
-- away from the true site-wide uptime. With an even check distribution
-- the difference is small; with uneven distribution it can be off by
-- several percentage points.
--
-- The fixed view computes:
--   uptime = sum(UP checks across all routes) / sum(total checks)
-- which is the correct weighted aggregate.
--
-- Two further behaviour improvements while we're here:
--   - `routes_down` excludes paused routes (they shouldn't count as
--     "down" for the dashboard's "needs attention" tally).
--   - `avg_response_ms_24h` is now the avg of *successful* check
--     response times only — DOWN checks have no meaningful response
--     time and were dragging the per-route averages.
--
-- We DROP the view before recreating because Postgres refuses to swap a
-- view's column type via `create or replace view` — the old view
-- exposed `checks_24h` as numeric (sum of bigint), the new one returns
-- bigint.

drop view if exists public.website_uptime_stats;

create view public.website_uptime_stats as
select
  w.id      as website_id,
  w.user_id as user_id,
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
  coalesce(count(l.id), 0)::bigint as checks_24h,
  count(distinct r.id)             as route_count,
  count(distinct case
    when r.last_status = 'DOWN' and r.is_active then r.id
  end) as routes_down
from public.websites w
left join public.routes r on r.website_id = w.id
left join public.monitoring_logs l
  on l.route_id = r.id and l.checked_at > now() - interval '24 hours'
group by w.id, w.user_id;

notify pgrst, 'reload schema';
