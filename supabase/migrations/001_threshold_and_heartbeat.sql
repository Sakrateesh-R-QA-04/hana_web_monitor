-- ==========================================================
-- Migration 001 — failure threshold + cron heartbeat
--
-- Safe to run against an existing database (additive only — no drops,
-- no data loss). After this runs, schema.sql and live DB match.
-- ==========================================================

-- 1. alert_threshold on websites (default 2 — two consecutive DOWN checks
--    required before firing a DOWN alert).
alter table public.websites
  add column if not exists alert_threshold int not null default 2
  check (alert_threshold between 1 and 10);

-- 2. cron_heartbeats table — used for the dead-man check on the monitor.
create table if not exists public.cron_heartbeats (
  name         text primary key,
  last_seen_at timestamptz not null default now()
);

insert into public.cron_heartbeats (name) values ('monitor')
  on conflict (name) do nothing;

alter table public.cron_heartbeats enable row level security;

drop policy if exists "heartbeats_select_all_authenticated" on public.cron_heartbeats;
create policy "heartbeats_select_all_authenticated" on public.cron_heartbeats
  for select using (auth.role() = 'authenticated');
