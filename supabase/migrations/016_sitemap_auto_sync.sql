-- Auto-sync metadata for sitemaps.
--
-- The existing `last_synced_at` only records when a sync ran. To poll a
-- sitemap efficiently we also need:
--   * Whether the user wants auto-sync at all (opt-out).
--   * How often to poll (default every 6h).
--   * The HTTP cache validators from the last successful fetch — so we can
--     send `If-None-Match` / `If-Modified-Since` and get a 304 back when
--     the sitemap hasn't changed (zero parsing, zero route writes).
--   * A snapshot of what changed in the last sync so the dashboard can
--     show "added 3, deactivated 1" without re-running the diff.
--   * The last failure (if any) so the dashboard can flag a broken sitemap
--     instead of silently displaying stale data.

alter table public.websites
  add column if not exists sitemap_auto_sync boolean not null default true,
  add column if not exists sitemap_sync_interval_hours int not null default 6,
  add column if not exists sitemap_etag text,
  add column if not exists sitemap_last_modified text,
  add column if not exists sitemap_last_diff jsonb,
  add column if not exists sitemap_last_error text,
  add column if not exists sitemap_last_status text;  -- 'ok' | 'unchanged' | 'error'

-- Sane bounds so a typo can't queue ten-thousand syncs an hour.
alter table public.websites
  drop constraint if exists websites_sitemap_sync_interval_hours_check;
alter table public.websites
  add constraint websites_sitemap_sync_interval_hours_check
    check (sitemap_sync_interval_hours between 1 and 168);

-- Partial index — the sitemap tick scans for "is_active and auto_sync on
-- and due for a poll". Tiny table but tinier index = cheaper plans.
create index if not exists websites_sitemap_due_idx
  on public.websites (last_synced_at)
  where is_active = true and sitemap_auto_sync = true;

notify pgrst, 'reload schema';
