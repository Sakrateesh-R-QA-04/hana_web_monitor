-- Aggregate RPCs for dashboard rendering at fleet scale (500+ sites).
--
-- Problem: the dashboard previously fetched per-site data via a parallel
-- loop of N small queries (N = number of websites). At 7 sites that
-- finishes in ~50ms; at 500 sites it takes 4–15 seconds and saturates
-- the request pool. Worse, `lastCheckedByWebsite` was the heaviest
-- offender because every site ran a separate "ORDER BY last_checked_at
-- DESC LIMIT 1" round-trip.
--
-- Fix: single SQL queries that aggregate server-side and return one
-- row per website. PostgREST runs these as ordinary RPCs, the dashboard
-- consumes the resulting maps in a single .rpc() call.

-- ── 1. Per-site MAX(last_checked_at) for ACTIVE routes ────────────────
create or replace function public.latest_check_by_website()
returns table (
  website_id      uuid,
  last_checked_at timestamptz
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    r.website_id,
    max(r.last_checked_at) as last_checked_at
  from public.routes r
  where r.is_active = true
    and r.last_checked_at is not null
  group by r.website_id;
$$;

grant execute on function public.latest_check_by_website()
  to authenticated, anon;

-- ── 2. Per-site count of currently-DOWN routes ────────────────────────
-- Already available via website_uptime_stats.routes_down, but exposing
-- it as a dedicated function lets the dashboard fetch a slim
-- (website_id, routes_down) map without pulling the whole stats view.
create or replace function public.routes_down_by_website()
returns table (
  website_id  uuid,
  routes_down bigint
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    r.website_id,
    count(*) filter (where r.last_status = 'DOWN' and r.is_active)::bigint as routes_down
  from public.routes r
  where r.is_active = true
  group by r.website_id;
$$;

grant execute on function public.routes_down_by_website()
  to authenticated, anon;

notify pgrst, 'reload schema';
