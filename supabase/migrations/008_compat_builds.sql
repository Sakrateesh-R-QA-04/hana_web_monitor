-- Cross-browser compatibility builds. Each row represents one "Run compat
-- test" click — the worker (scripts/cron.ts) picks up queued rows, launches
-- Playwright browsers, captures screenshots, and uploads them to the
-- `compat-screenshots` Storage bucket.
--
-- Screenshots are stored as objects keyed by `{build_id}/{slug}.png`. The
-- server generates signed URLs when serving builds to the UI so only
-- authenticated users can view them.

create table if not exists public.compat_builds (
  id uuid primary key default gen_random_uuid(),
  website_id uuid not null references public.websites(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  target_url text not null,
  status text not null
    check (status in ('queued','running','completed','failed'))
    default 'queued',
  -- Requested browser matrix — array of { engine, name, viewport, device? }
  browsers jsonb not null default '[]'::jsonb,
  -- Captured results — array of { engine, name, viewport, storage_path, error? }
  screenshots jsonb not null default '[]'::jsonb,
  error_message text,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);

create index if not exists idx_compat_builds_website
  on public.compat_builds(website_id);
create index if not exists idx_compat_builds_status
  on public.compat_builds(status);

alter table public.compat_builds enable row level security;

-- Users see only their own builds.
create policy "own compat builds - select"
  on public.compat_builds for select
  using (user_id = auth.uid());

create policy "own compat builds - insert"
  on public.compat_builds for insert
  with check (user_id = auth.uid());

-- Update / delete via service role only (worker writes results).
-- Users get implicit access through the select policy.

-- Storage bucket for screenshots. Private — served via signed URLs from the
-- API route. If the bucket already exists (re-run), this is a no-op.
insert into storage.buckets (id, name, public)
  values ('compat-screenshots', 'compat-screenshots', false)
  on conflict (id) do nothing;

-- Storage RLS — users can read objects from builds they own.
create policy "own compat screenshots - select"
  on storage.objects for select
  using (
    bucket_id = 'compat-screenshots'
    and exists (
      select 1 from public.compat_builds cb
      where cb.id::text = (storage.foldername(name))[1]
        and cb.user_id = auth.uid()
    )
  );

notify pgrst, 'reload schema';
