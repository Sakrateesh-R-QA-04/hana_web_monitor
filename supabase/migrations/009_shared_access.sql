-- Internal-tool RLS reset: every authenticated user can see and modify
-- every row across every monitoring/SEO/compat table. The existing
-- per-user RLS policies were causing two problems for the team:
--
--   1. A website added by user A was invisible to user B.
--   2. Aggregate views (website_uptime_stats) ignore RLS and return all
--      rows, while the regular tables filter by user_id — producing
--      nonsensical dashboard math like "All routes UP: -1".
--
-- We KEEP the user_id columns on websites and compat_builds as a "who
-- created this" audit trail, but RLS no longer uses them.
--
-- This migration is idempotent — it can be re-run safely.

-- ─── websites ────────────────────────────────────────────────────────────
drop policy if exists "websites_select_own" on public.websites;
drop policy if exists "websites_insert_own" on public.websites;
drop policy if exists "websites_update_own" on public.websites;
drop policy if exists "websites_delete_own" on public.websites;
drop policy if exists "websites_all_authenticated" on public.websites;

create policy "websites_all_authenticated" on public.websites
  for all
  using (auth.uid() is not null)
  with check (auth.uid() is not null);

-- ─── routes ──────────────────────────────────────────────────────────────
drop policy if exists "routes_select_own" on public.routes;
drop policy if exists "routes_insert_own" on public.routes;
drop policy if exists "routes_update_own" on public.routes;
drop policy if exists "routes_delete_own" on public.routes;
drop policy if exists "routes_all_authenticated" on public.routes;

create policy "routes_all_authenticated" on public.routes
  for all
  using (auth.uid() is not null)
  with check (auth.uid() is not null);

-- ─── monitoring_logs ─────────────────────────────────────────────────────
-- Read-only via RLS; writes happen exclusively through the service-role
-- client in the cron sweep.
drop policy if exists "logs_select_own" on public.monitoring_logs;
drop policy if exists "logs_select_all_authenticated" on public.monitoring_logs;

create policy "logs_select_all_authenticated" on public.monitoring_logs
  for select
  using (auth.uid() is not null);

-- ─── alerts ──────────────────────────────────────────────────────────────
drop policy if exists "alerts_select_own" on public.alerts;
drop policy if exists "alerts_select_all_authenticated" on public.alerts;

create policy "alerts_select_all_authenticated" on public.alerts
  for select
  using (auth.uid() is not null);

-- ─── seo_audits / seo_issues ─────────────────────────────────────────────
drop policy if exists "seo_audits_select_own" on public.seo_audits;
drop policy if exists "seo_audits_select_all_authenticated" on public.seo_audits;

create policy "seo_audits_select_all_authenticated" on public.seo_audits
  for select
  using (auth.uid() is not null);

drop policy if exists "seo_issues_select_own" on public.seo_issues;
drop policy if exists "seo_issues_select_all_authenticated" on public.seo_issues;

create policy "seo_issues_select_all_authenticated" on public.seo_issues
  for select
  using (auth.uid() is not null);

-- ─── compat_builds ───────────────────────────────────────────────────────
drop policy if exists "own compat builds - select" on public.compat_builds;
drop policy if exists "own compat builds - insert" on public.compat_builds;
drop policy if exists "compat_builds_all_authenticated" on public.compat_builds;

create policy "compat_builds_all_authenticated" on public.compat_builds
  for all
  using (auth.uid() is not null)
  with check (auth.uid() is not null);

-- ─── compat-screenshots Storage bucket ───────────────────────────────────
-- Replace the user-scoped storage policy with one that lets any
-- authenticated user read screenshots.
drop policy if exists "own compat screenshots - select" on storage.objects;
drop policy if exists "compat_screenshots_select_all_auth" on storage.objects;

create policy "compat_screenshots_select_all_auth"
  on storage.objects for select
  using (
    bucket_id = 'compat-screenshots'
    and auth.uid() is not null
  );

-- ─── cron_heartbeats ─────────────────────────────────────────────────────
-- Already had a permissive select policy — make sure it's still there.
drop policy if exists "heartbeats_select_all_authenticated" on public.cron_heartbeats;
create policy "heartbeats_select_all_authenticated" on public.cron_heartbeats
  for select
  using (auth.uid() is not null);

notify pgrst, 'reload schema';
