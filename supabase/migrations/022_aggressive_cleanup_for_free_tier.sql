-- Aggressive automated cleanup tuned for the free tier.
--
-- Storage budget (Supabase free tier = 500 MB):
--   * monitoring_logs is 99%+ UP rows. Keeping all of them at 30-day
--     retention uses ~2.2 GB at our scale (7 sites × ~500 routes).
--   * Trimming to 24h of UP logs + 7d of DOWN logs drops that to
--     ~150 MB — well inside the free tier.
--
-- Retention chosen:
--   * monitoring_logs status='UP':       24 hours
--       Why: the dashboard's response-time chart and hourly bar chart
--       both look back 24h. Anything older isn't displayed anywhere.
--   * monitoring_logs status='DOWN':     7 days
--       Why: long enough to debug "what happened last weekend?" without
--       paying storage cost forever. 99% of debugging happens within
--       hours of an incident.
--   * alerts type='RECOVERED':           24 hours
--       Why: shown on the dashboard's "Recent alerts" panel for context;
--       beyond 24h they're noise. We never re-fire on an old recovery
--       so deleting is safe.
--   * alerts type='DOWN':                90 days
--       Why: these are the incident records you want for SLA reporting.
--       Slack/email already fired; no functional impact from keeping
--       them around longer.
--
-- Scheduling: via pg_cron, hourly. Independent of the Next.js dev server
-- running, so the cleanup happens reliably even if you stop developing
-- for the night.

-- ── 1. Make sure pg_cron is enabled ───────────────────────────────────
-- Most Supabase projects have it pre-enabled. If not, the dashboard
-- (Database → Extensions → search "pg_cron") flips it on.
create extension if not exists pg_cron;

-- ── 2. Cleanup function — single transaction per call ────────────────
-- Returns the per-table delete counts so you can SELECT * FROM
-- run_monitoring_cleanup() ad-hoc to see what it pruned.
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
  -- 24h retention for UP logs (hot data the dashboard reads)
  with d as (
    delete from public.monitoring_logs
     where status = 'UP'
       and checked_at < now() - interval '24 hours'
    returning 1
  )
  select count(*) into up_n from d;

  -- 7-day retention for DOWN logs (debugging window)
  with d as (
    delete from public.monitoring_logs
     where status = 'DOWN'
       and checked_at < now() - interval '7 days'
    returning 1
  )
  select count(*) into dn_n from d;

  -- 24h retention for RECOVERED alerts (UI context, not SLA records)
  with d as (
    delete from public.alerts
     where type = 'RECOVERED'
       and created_at < now() - interval '24 hours'
    returning 1
  )
  select count(*) into rec_n from d;

  -- 90-day retention for DOWN alerts (SLA / incident records)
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

-- ── 3. Schedule it hourly ─────────────────────────────────────────────
-- cron.schedule is idempotent on (jobname, schedule) — re-running this
-- migration just updates the schedule, doesn't create duplicates.
do $$
begin
  -- Remove any old cleanup job from earlier migrations
  perform cron.unschedule('monitoring-logs-cleanup')
    where exists (select 1 from cron.job where jobname = 'monitoring-logs-cleanup');
exception when others then
  null;  -- swallow "job does not exist" errors
end$$;

select cron.schedule(
  'monitoring-cleanup-hourly',
  '0 * * * *',  -- top of every hour, UTC
  $$ select public.run_monitoring_cleanup() $$
);

-- Verify the schedule is active. The select returns one row when the
-- job is registered correctly.
-- (Run manually after migrating: SELECT * FROM cron.job WHERE jobname='monitoring-cleanup-hourly';)

notify pgrst, 'reload schema';
