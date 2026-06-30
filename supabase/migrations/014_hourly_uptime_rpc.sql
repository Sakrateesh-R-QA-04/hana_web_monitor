-- Server-side hourly aggregation for the website detail page's "Last 24
-- hours" bar chart.
--
-- The page previously fetched the most recent 500 logs and bucketed them
-- in JS. For a site with 500 routes checked every 5 minutes, 500 logs is
-- ~5 minutes of activity — so only 1–2 hour buckets had data and the
-- other 22 rendered as empty gray bars (misleading: it implied "no
-- checks recorded for 22 hours" when in reality checks DID happen, just
-- outside the fetched window).
--
-- This RPC returns at most 24 rows (one per hour with any data) — the
-- aggregation runs in Postgres against the existing
-- `(route_id, checked_at desc)` index, so it stays fast even on
-- multi-hundred-route sites.

create or replace function public.hourly_uptime_for_website(
  p_website_id uuid
) returns table (
  hour_start      timestamptz,
  up_count        bigint,
  down_count      bigint,
  avg_response_ms int
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    date_trunc('hour', l.checked_at) as hour_start,
    sum(case when l.status = 'UP' then 1 else 0 end)::bigint as up_count,
    sum(case when l.status = 'DOWN' then 1 else 0 end)::bigint as down_count,
    coalesce(
      round(avg(case when l.status = 'UP' then l.response_ms end))::int,
      0
    ) as avg_response_ms
  from public.monitoring_logs l
  join public.routes r on r.id = l.route_id
  where r.website_id = p_website_id
    and l.checked_at > now() - interval '24 hours'
  group by date_trunc('hour', l.checked_at)
  order by hour_start;
$$;

grant execute on function public.hourly_uptime_for_website(uuid)
  to authenticated, anon;

notify pgrst, 'reload schema';
