-- ==========================================================
-- Migration 002 — SEO audits
--
-- Additive only (no drops). Adds two tables that let us run & persist
-- the SEO checklist results per website + per route.
-- ==========================================================

create table if not exists public.seo_audits (
  id             uuid primary key default gen_random_uuid(),
  website_id     uuid not null references public.websites(id) on delete cascade,
  status         text not null default 'running' check (status in ('running','done','failed')),
  pages_scanned  int  not null default 0,
  score          int,
  summary        jsonb,
  started_at     timestamptz not null default now(),
  finished_at    timestamptz,
  error_message  text
);

create index if not exists seo_audits_website_idx on public.seo_audits(website_id, started_at desc);

create table if not exists public.seo_issues (
  id           bigserial primary key,
  audit_id     uuid not null references public.seo_audits(id) on delete cascade,
  website_id   uuid not null references public.websites(id) on delete cascade,
  route_id     uuid references public.routes(id) on delete set null,
  category     text not null,
  rule         text not null,
  severity     text not null check (severity in ('fail','warn','info','manual','pass')),
  title        text not null,
  detail       text,
  created_at   timestamptz not null default now()
);

create index if not exists seo_issues_audit_idx   on public.seo_issues(audit_id);
create index if not exists seo_issues_website_idx on public.seo_issues(website_id, severity);
create index if not exists seo_issues_route_idx   on public.seo_issues(route_id);

alter table public.seo_audits enable row level security;
alter table public.seo_issues enable row level security;

drop policy if exists "seo_audits_select_own" on public.seo_audits;
create policy "seo_audits_select_own" on public.seo_audits
  for select using (
    exists (select 1 from public.websites w where w.id = seo_audits.website_id and w.user_id = auth.uid())
  );

drop policy if exists "seo_issues_select_own" on public.seo_issues;
create policy "seo_issues_select_own" on public.seo_issues
  for select using (
    exists (select 1 from public.websites w where w.id = seo_issues.website_id and w.user_id = auth.uid())
  );
