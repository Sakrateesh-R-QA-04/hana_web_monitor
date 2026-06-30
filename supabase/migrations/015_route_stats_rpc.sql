-- Fast per-website route stats — fixes 57014 on the website detail page.
--
-- The website detail page calls
--   sb.from("route_uptime_stats").select("*").eq("website_id", X)
-- which reads the `route_uptime_stats` view defined in migration 012.
-- That view does a GROUP BY on monitoring_logs across EVERY route in
-- EVERY site, and only then exposes website_id as an output column
-- for the post-filter. With multi-million-row monitoring_logs the
-- aggregation runs site-wide before the predicate is applied — and
-- on multi-site installs that pushes past Supabase's 8s
-- statement_timeout, surfacing as Postgres error 57014.
--
-- Predicate pushdown CAN work here (r.website_id is in the GROUP BY
-- key), but it's not reliable across planner versions, especially when
-- the LEFT JOIN to websites stays in the plan to expose w.user_id.
--
-- Fix: a parameterised RPC that bakes the website_id filter into the
-- WHERE clause, so the planner only ever touches logs for the requested
-- site. Functionally identical output to the view's row shape — drop-in
-- replacement for the existing `.from("route_uptime_stats")` call.

create or replace function public.route_stats_for_website(
  p_website_id uuid
) returns table (
  route_id            uuid,
  website_id          uuid,
  user_id             uuid,
  uptime_24h          numeric,
  avg_response_ms_24h int,
  checks_24h          bigint,
  up_checks_24h       bigint
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    r.id        as route_id,
    r.website_id,
    w.user_id,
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
    count(l.id)::bigint as checks_24h,
    sum(case when l.status = 'UP' then 1 else 0 end)::bigint as up_checks_24h
  from public.routes r
  join public.websites w on w.id = r.website_id
  left join public.monitoring_logs l
    on l.route_id = r.id and l.checked_at > now() - interval '24 hours'
  where r.website_id = p_website_id
  group by r.id, r.website_id, w.user_id;
$$;

grant execute on function public.route_stats_for_website(uuid)
  to authenticated, anon;

notify pgrst, 'reload schema';
