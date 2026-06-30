-- Tighter time window for `logs_for_website`.
--
-- The migration-013 version used `checked_at > now() - interval '30 days'`,
-- which on a busy multi-hundred-route site (e.g. bestflorist_dev with
-- 484 routes producing thousands of DOWN logs/day during an outage)
-- pushes past the 8s statement_timeout when LIMIT'd to 500 — Postgres
-- has to scan the merge of every route's index slice across the full
-- 30-day window before applying the LIMIT.
--
-- This migration keeps the same RPC name (zero call-site rename) but
-- adds a `p_hours` parameter so the caller can scope the lookback.
-- Default is 24 hours, matching the only practical use of these logs
-- on the website detail page (response-time chart + recent-checks table).
-- The hourly bar chart and per-route 24h uptime stats already come from
-- their own aggregate RPCs, so 24h of logs is plenty for the page.
--
-- Existing callers that pass only `(p_website_id, p_limit)` get the
-- 24h default, which is what they wanted anyway — `migrations/013`'s
-- 30-day window was always more than the page needed.

-- Drop and recreate so the parameter list is correct (Postgres won't
-- let you change the parameter signature with CREATE OR REPLACE).
drop function if exists public.logs_for_website(uuid, int);
drop function if exists public.logs_for_website(uuid, int, int);

create or replace function public.logs_for_website(
  p_website_id uuid,
  p_limit int default 200,
  p_hours int default 24
) returns setof public.monitoring_logs
language sql
stable
security invoker
set search_path = public
as $$
  select l.*
  from public.monitoring_logs l
  where l.checked_at > now() - (greatest(1, least(coalesce(p_hours, 24), 720)) || ' hours')::interval
    and l.route_id in (
      select id from public.routes where website_id = p_website_id
    )
  order by l.checked_at desc
  limit greatest(1, least(coalesce(p_limit, 200), 5000));
$$;

grant execute on function public.logs_for_website(uuid, int, int)
  to authenticated, anon;

notify pgrst, 'reload schema';
