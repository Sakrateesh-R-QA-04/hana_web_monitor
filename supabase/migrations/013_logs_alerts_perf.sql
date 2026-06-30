-- Performance fix for the per-website log/alert RPCs.
--
-- Both `logs_for_website` and `alerts_for_website` use the pattern:
--   SELECT * FROM logs/alerts WHERE route_id IN <site's routes>
--   ORDER BY checked_at/created_at DESC
--   LIMIT N
--
-- The existing indexes are all (route_id, time DESC) — perfect for
-- per-route queries but NOT for "give me the latest N rows across
-- many routes" because Postgres can't stream the index in time-DESC
-- order across multiple route_ids without a final sort.
--
-- With 30-day retention × 500 routes/site × 288 checks/day, the sort
-- can hit several million rows. Default Supabase statement_timeout is
-- 8 seconds, hence Postgres error 57014 (query_canceled).
--
-- Fix:
--   1. Add a single-column descending index on `checked_at` for
--      monitoring_logs (and `created_at` for alerts). Lets Postgres
--      walk the most recent rows first and stop at LIMIT.
--   2. Add a 30-day time-window guard to both RPCs as belt-and-
--      suspenders so the planner has another way to prune.

create index if not exists logs_checked_at_desc_idx
  on public.monitoring_logs(checked_at desc);

create index if not exists alerts_created_at_desc_idx
  on public.alerts(created_at desc);

create or replace function public.logs_for_website(
  p_website_id uuid,
  p_limit int default 200
) returns setof public.monitoring_logs
language sql
stable
security invoker
set search_path = public
as $$
  select l.*
  from public.monitoring_logs l
  join public.routes r on r.id = l.route_id
  where r.website_id = p_website_id
    -- 30-day window aligns with LOG_RETENTION_DAYS default; older
    -- rows shouldn't exist anyway but the predicate gives the planner
    -- a cheap range-scan hint.
    and l.checked_at > now() - interval '30 days'
  order by l.checked_at desc
  limit greatest(1, least(coalesce(p_limit, 200), 5000));
$$;

grant execute on function public.logs_for_website(uuid, int) to authenticated, anon;

create or replace function public.alerts_for_website(
  p_website_id uuid,
  p_limit int default 50
) returns setof public.alerts
language sql
stable
security invoker
set search_path = public
as $$
  select a.*
  from public.alerts a
  join public.routes r on r.id = a.route_id
  where r.website_id = p_website_id
    and a.created_at > now() - interval '90 days'
  order by a.created_at desc
  limit greatest(1, least(coalesce(p_limit, 50), 1000));
$$;

grant execute on function public.alerts_for_website(uuid, int) to authenticated, anon;

notify pgrst, 'reload schema';
