-- ==========================================================
-- Website Monitoring System — Supabase schema (multi-route)
--
-- A "website" is a domain/site (name + base URL). Each website has many
-- "routes" (individual paths like /, /pricing, /api/health). Routes are
-- monitored independently; each check writes a log, and state changes
-- (UP↔DOWN) create alerts scoped to the specific route.
--
-- This script is idempotent-ish: it drops and recreates everything, so
-- re-running wipes all logs and alerts. Run in Supabase SQL Editor.
-- ==========================================================

create extension if not exists "pgcrypto";

-- Drop in dependency order.
drop view  if exists public.website_uptime_stats;
drop view  if exists public.route_uptime_stats;
drop table if exists public.seo_issues;
drop table if exists public.seo_audits;
drop table if exists public.alerts;
drop table if exists public.monitoring_logs;
drop table if exists public.routes;
drop table if exists public.websites;
drop table if exists public.cron_heartbeats;

-- ----------------------------------------------------------
-- websites: the site/domain (one row per monitored site)
-- ----------------------------------------------------------
create table public.websites (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references auth.users(id) on delete cascade,
  name             text not null,
  base_url         text not null,
  interval_minutes int  not null default 5 check (interval_minutes in (1, 5, 10, 15, 30, 60)),
  -- Consecutive DOWN checks required before a DOWN alert fires. 1 = immediate.
  alert_threshold  int  not null default 2 check (alert_threshold between 1 and 10),
  is_active        boolean not null default true,
  alert_email      text,
  sitemap_url      text,
  last_synced_at   timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index websites_user_id_idx on public.websites(user_id);

-- ----------------------------------------------------------
-- routes: individual paths on a website
-- ----------------------------------------------------------
create table public.routes (
  id              uuid primary key default gen_random_uuid(),
  website_id      uuid not null references public.websites(id) on delete cascade,
  path            text not null,
  is_active       boolean not null default true,
  last_checked_at timestamptz,
  last_status     text check (last_status in ('UP','DOWN')),
  created_at      timestamptz not null default now(),
  unique (website_id, path)
);

create index routes_website_idx on public.routes(website_id);
create index routes_active_idx  on public.routes(is_active) where is_active = true;

-- ----------------------------------------------------------
-- monitoring_logs: one row per check of a route
-- ----------------------------------------------------------
create table public.monitoring_logs (
  id            bigserial primary key,
  route_id      uuid not null references public.routes(id) on delete cascade,
  status        text not null check (status in ('UP','DOWN')),
  status_code   int,
  response_ms   int,
  error_message text,
  checked_at    timestamptz not null default now()
);

create index logs_route_time_idx on public.monitoring_logs(route_id, checked_at desc);
create index logs_status_idx     on public.monitoring_logs(route_id, status);

-- ----------------------------------------------------------
-- alerts: one row per state change on a route
-- ----------------------------------------------------------
create table public.alerts (
  id          bigserial primary key,
  route_id    uuid not null references public.routes(id) on delete cascade,
  type        text not null check (type in ('DOWN','RECOVERED')),
  message     text,
  email_sent  boolean not null default false,
  created_at  timestamptz not null default now()
);

create index alerts_route_idx on public.alerts(route_id, created_at desc);

-- ----------------------------------------------------------
-- seo_audits: one row per audit run for a website
-- ----------------------------------------------------------
create table public.seo_audits (
  id             uuid primary key default gen_random_uuid(),
  website_id     uuid not null references public.websites(id) on delete cascade,
  status         text not null default 'running' check (status in ('running','done','failed')),
  pages_scanned  int  not null default 0,
  score          int,                -- 0-100, computed after run
  summary        jsonb,              -- counts by severity/category
  started_at     timestamptz not null default now(),
  finished_at    timestamptz,
  error_message  text
);

create index seo_audits_website_idx on public.seo_audits(website_id, started_at desc);

-- ----------------------------------------------------------
-- seo_issues: one row per finding within an audit
-- ----------------------------------------------------------
create table public.seo_issues (
  id           bigserial primary key,
  audit_id     uuid not null references public.seo_audits(id) on delete cascade,
  website_id   uuid not null references public.websites(id) on delete cascade,
  route_id     uuid references public.routes(id) on delete set null, -- null = site-level
  category     text not null,
  rule         text not null,      -- stable machine-readable id (e.g. 'missing-title')
  severity     text not null check (severity in ('fail','warn','info','manual','pass')),
  title        text not null,      -- short human-readable summary
  detail       text,               -- specifics: actual value, URL, count
  created_at   timestamptz not null default now()
);

create index seo_issues_audit_idx    on public.seo_issues(audit_id);
create index seo_issues_website_idx  on public.seo_issues(website_id, severity);
create index seo_issues_route_idx    on public.seo_issues(route_id);

-- ----------------------------------------------------------
-- cron_heartbeats: single-row-per-job table updated on every sweep.
-- Used to detect a silently-failed cron runner (dead-man check).
-- Writes happen from the service role (bypasses RLS).
-- ----------------------------------------------------------
create table public.cron_heartbeats (
  name         text primary key,
  last_seen_at timestamptz not null default now()
);

-- Seed the 'monitor' heartbeat row so the first read is cleanly NULL-less.
insert into public.cron_heartbeats (name) values ('monitor')
  on conflict (name) do nothing;

-- ----------------------------------------------------------
-- updated_at trigger for websites
-- ----------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_websites_updated_at on public.websites;
create trigger trg_websites_updated_at
  before update on public.websites
  for each row execute function public.touch_updated_at();

-- ==========================================================
-- Row Level Security
-- ==========================================================
alter table public.websites        enable row level security;
alter table public.routes          enable row level security;
alter table public.monitoring_logs enable row level security;
alter table public.alerts          enable row level security;
alter table public.seo_audits      enable row level security;
alter table public.seo_issues      enable row level security;
alter table public.cron_heartbeats enable row level security;

-- Realtime: push seo_audits row changes to subscribed clients so notifications
-- can pop the moment a background audit finishes.
do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'seo_audits'
  ) then
    alter publication supabase_realtime add table public.seo_audits;
  end if;
end$$;

-- seo_audits + seo_issues: user can read rows for their sites; writes via service role.
create policy "seo_audits_select_own" on public.seo_audits
  for select using (
    exists (select 1 from public.websites w where w.id = seo_audits.website_id and w.user_id = auth.uid())
  );
create policy "seo_issues_select_own" on public.seo_issues
  for select using (
    exists (select 1 from public.websites w where w.id = seo_issues.website_id and w.user_id = auth.uid())
  );

-- cron_heartbeats: any signed-in user may read (it's diagnostic); writes are
-- service-role only (no policy for insert/update → blocked by RLS for users).
create policy "heartbeats_select_all_authenticated" on public.cron_heartbeats
  for select using (auth.role() = 'authenticated');

-- websites: owner-only CRUD
create policy "websites_select_own" on public.websites
  for select using (auth.uid() = user_id);
create policy "websites_insert_own" on public.websites
  for insert with check (auth.uid() = user_id);
create policy "websites_update_own" on public.websites
  for update using (auth.uid() = user_id);
create policy "websites_delete_own" on public.websites
  for delete using (auth.uid() = user_id);

-- routes: readable/writable only via the owning website
create policy "routes_select_own" on public.routes
  for select using (
    exists (select 1 from public.websites w where w.id = routes.website_id and w.user_id = auth.uid())
  );
create policy "routes_insert_own" on public.routes
  for insert with check (
    exists (select 1 from public.websites w where w.id = routes.website_id and w.user_id = auth.uid())
  );
create policy "routes_update_own" on public.routes
  for update using (
    exists (select 1 from public.websites w where w.id = routes.website_id and w.user_id = auth.uid())
  );
create policy "routes_delete_own" on public.routes
  for delete using (
    exists (select 1 from public.websites w where w.id = routes.website_id and w.user_id = auth.uid())
  );

-- monitoring_logs: user can read logs for their routes; writes done by service role (cron)
create policy "logs_select_own" on public.monitoring_logs
  for select using (
    exists (
      select 1
      from public.routes r
      join public.websites w on w.id = r.website_id
      where r.id = monitoring_logs.route_id and w.user_id = auth.uid()
    )
  );

-- alerts: user can read alerts for their routes
create policy "alerts_select_own" on public.alerts
  for select using (
    exists (
      select 1
      from public.routes r
      join public.websites w on w.id = r.website_id
      where r.id = alerts.route_id and w.user_id = auth.uid()
    )
  );

-- ==========================================================
-- Helper functions: per-website logs / alerts
--
-- Avoid sending IN-clauses with hundreds of UUIDs from the client (which
-- trips PostgREST's URL length limit). These JOIN `routes` server-side.
-- SECURITY INVOKER means RLS on the underlying tables still applies.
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

-- ==========================================================
-- Helper views: uptime stats
-- ==========================================================

-- Per-route 24h stats
create or replace view public.route_uptime_stats as
select
  r.id as route_id,
  r.website_id,
  w.user_id,
  coalesce(
    round(100.0 * sum(case when l.status = 'UP' then 1 else 0 end)
                  / nullif(count(l.id), 0), 2),
    0
  ) as uptime_24h,
  coalesce(round(avg(l.response_ms))::int, 0) as avg_response_ms_24h,
  count(l.id) as checks_24h
from public.routes r
join public.websites w on w.id = r.website_id
left join public.monitoring_logs l
  on l.route_id = r.id and l.checked_at > now() - interval '24 hours'
group by r.id, r.website_id, w.user_id;

-- Per-website 24h roll-up (average across routes)
create or replace view public.website_uptime_stats as
select
  w.id as website_id,
  w.user_id,
  coalesce(round(avg(s.uptime_24h)::numeric, 2), 0) as uptime_24h,
  coalesce(round(avg(s.avg_response_ms_24h))::int, 0) as avg_response_ms_24h,
  coalesce(sum(s.checks_24h), 0) as checks_24h,
  count(s.route_id) as route_count,
  sum(case when r.last_status = 'DOWN' then 1 else 0 end) as routes_down
from public.websites w
left join public.routes r on r.website_id = w.id
left join public.route_uptime_stats s on s.route_id = r.id
group by w.id, w.user_id;
