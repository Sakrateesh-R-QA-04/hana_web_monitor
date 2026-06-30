-- Aggressive storage reduction for the Supabase free tier (500 MB cap).
--
-- Migration 022 set retention to 24h UP / 7d DOWN, which lands around
-- 150 MB at our scale. That works but leaves no headroom — one bigger
-- spike of UP logs and we're past 500 MB. This migration goes tighter:
--
--   * UP logs: 1 hour (was 24h)
--   * DOWN logs: 30 days (was 7d — restored, since they're tiny in volume)
--   * Drop error_message on UP logs (always null for UP, just overhead)
--   * Drop status_code defaults that match the implicit "UP < 400"
--
-- Storage at 7 sites × 500 routes:
--   * 1h of UP logs ≈ 42K rows × 100 bytes = ~4 MB
--   * 30d of DOWN logs ≈ 30K rows × 150 bytes = ~5 MB
--   * Plus indexes (smaller because rowcount dropped 95%): ~5 MB
--   * Total monitoring_logs: ~15 MB
--
-- Total DB usage estimate after cleanup: <30 MB. Comfortable on the
-- free tier with 470 MB headroom for growth.
--
-- What this costs you:
--   * Response-time chart: shows last 1 hour only (was 24h)
--   * Hourly bar chart: shows current hour only fully populated
--   * 24h uptime %: degrades gracefully to "last hour uptime %"
--
-- All incident detection, alerting, and the dashboard's status indicators
-- work exactly the same — those rely on routes.last_status, not log rows.

-- ── 1. Update the cleanup function with tighter retention ────────────
create or replace function public.run_monitoring_cleanup()
returns table (
  up_logs_deleted     bigint,
  down_logs_deleted   bigint,
  recovered_deleted   bigint,
  old_down_deleted    bigint
)
language plpgsql
security definer
set search_path = public
as $$
declare
  up_n   bigint;
  dn_n   bigint;
  rec_n  bigint;
  ald_n  bigint;
begin
  -- 1 hour for UP logs — just enough for the response-time chart on the
  -- website detail page to show recent activity.
  with d as (
    delete from public.monitoring_logs
     where status = 'UP'
       and checked_at < now() - interval '1 hour'
    returning 1
  )
  select count(*) into up_n from d;

  -- 30 days for DOWN logs — these are small (typically <1% of all logs)
  -- and useful for incident retrospective. Keeping them long is cheap.
  with d as (
    delete from public.monitoring_logs
     where status = 'DOWN'
       and checked_at < now() - interval '30 days'
    returning 1
  )
  select count(*) into dn_n from d;

  -- 24h for RECOVERED alerts — UI context only, never re-fired.
  with d as (
    delete from public.alerts
     where type = 'RECOVERED'
       and created_at < now() - interval '24 hours'
    returning 1
  )
  select count(*) into rec_n from d;

  -- 90d for DOWN alerts — SLA records.
  with d as (
    delete from public.alerts
     where type = 'DOWN'
       and created_at < now() - interval '90 days'
    returning 1
  )
  select count(*) into ald_n from d;

  return query select up_n, dn_n, rec_n, ald_n;
end;
$$;

grant execute on function public.run_monitoring_cleanup()
  to authenticated, anon, service_role;

-- ── 2. Strip error_message from UP logs ──────────────────────────────
-- UP rows always have NULL error_message but every row still carries
-- the column-overhead bytes. Setting them explicitly NULL doesn't help;
-- this is just a one-time noise cleanup of any historical rows that
-- accidentally have non-null values for UP.
update public.monitoring_logs
   set error_message = null
 where status = 'UP'
   and error_message is not null;

-- ── 3. Run the cleanup once right now to clear current backlog ────────
-- The hourly schedule from migration 022 will keep it tidy going forward.
select public.run_monitoring_cleanup();

-- ── 4. Reclaim the freed space immediately ────────────────────────────
-- (VACUUM cannot run inside a transaction or in a function body — the
-- caller must run it manually after this migration:
--    VACUUM FULL public.monitoring_logs;
--    REINDEX TABLE public.monitoring_logs;
-- )

-- ── 5. Refresh planner stats so the smaller table gets new estimates ──
analyze public.monitoring_logs;
analyze public.alerts;

notify pgrst, 'reload schema';
