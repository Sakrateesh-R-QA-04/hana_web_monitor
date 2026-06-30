-- ==========================================================
-- Migration 003 — per-website query helpers
--
-- Replaces client-side `IN (uuid1, uuid2, …500 UUIDs)` patterns that blow
-- past PostgREST's URL length limit when a site has hundreds of routes.
-- Both functions run as SECURITY INVOKER so RLS still applies: users only
-- see rows for websites they own.
-- ==========================================================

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
  order by a.created_at desc
  limit greatest(1, least(coalesce(p_limit, 50), 1000));
$$;

grant execute on function public.alerts_for_website(uuid, int) to authenticated, anon;
