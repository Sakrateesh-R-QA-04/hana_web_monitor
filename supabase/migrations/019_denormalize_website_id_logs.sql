-- Denormalize website_id onto monitoring_logs.
--
-- Why:
--   `logs_for_website` has to filter by route.website_id, which means
--   joining monitoring_logs (millions of rows) to routes (thousands).
--   On busy sites (bestflorist_dev: ~97K logs in the last 24h alone)
--   the planner sometimes picks a join order that scans too many
--   logs before applying the filter — producing the 57014 timeouts
--   you saw on the website detail page.
--
-- Fix:
--   1. Add `website_id` directly to monitoring_logs.
--   2. Backfill existing rows from routes (one UPDATE; ~848K rows
--      finishes in seconds because it's a hash-joined update against
--      a tiny table).
--   3. Make it NOT NULL with a CASCADE FK so deleting a website
--      automatically purges its logs (keeps cleanup correct).
--   4. Add a composite index on (website_id, checked_at DESC) which
--      `logs_for_website` will use as a direct range scan — no join.
--   5. Same denormalization helps `hourly_uptime_for_website` (also
--      a join + filter today).
--
-- Cost: ~10 MB extra per million rows for the uuid column. With our
-- ~848K rows and 30-day retention that's negligible.

-- 1. Add the column (nullable so the backfill can populate it).
alter table public.monitoring_logs
  add column if not exists website_id uuid;

-- 2. Backfill from routes. Hash-joined against ~3K route rows so
--    this is fast even for ~1M log rows.
update public.monitoring_logs l
   set website_id = r.website_id
  from public.routes r
 where l.route_id = r.id
   and l.website_id is null;

-- 3. After backfill, enforce NOT NULL + add the FK.
alter table public.monitoring_logs
  alter column website_id set not null;

alter table public.monitoring_logs
  drop constraint if exists monitoring_logs_website_id_fkey;
alter table public.monitoring_logs
  add constraint monitoring_logs_website_id_fkey
  foreign key (website_id) references public.websites(id) on delete cascade;

-- 4. The index that makes `logs_for_website` fast.
--    DESC matters — we always want the newest logs first. With this
--    index a "give me the last N logs for site X" query is a single
--    range scan with the filter and ordering both index-resident.
create index if not exists logs_website_checked_idx
  on public.monitoring_logs (website_id, checked_at desc);

-- 5. Drop the older logs_checked_at_desc_idx (added in migration 013).
--    The new composite is strictly better for our access patterns
--    and keeping both wastes write throughput.
drop index if exists public.logs_checked_at_desc_idx;

-- ── Update the two RPCs that previously joined to routes ─────────────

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
  -- Direct index scan on (website_id, checked_at DESC). No join.
  -- Both the filter and the ORDER BY are index-resident, so the
  -- planner reads the first N matching rows and stops.
  select l.*
  from public.monitoring_logs l
  where l.website_id = p_website_id
    and l.checked_at > now() - (greatest(1, least(coalesce(p_hours, 24), 720)) || ' hours')::interval
  order by l.checked_at desc
  limit greatest(1, least(coalesce(p_limit, 200), 5000));
$$;

grant execute on function public.logs_for_website(uuid, int, int)
  to authenticated, anon;

create or replace function public.hourly_uptime_for_website(
  p_website_id uuid
) returns table (
  hour_start      timestamptz,
  up_count        bigint,
  down_count      bigint,
  avg_response_ms int
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    date_trunc('hour', l.checked_at) as hour_start,
    sum(case when l.status = 'UP' then 1 else 0 end)::bigint as up_count,
    sum(case when l.status = 'DOWN' then 1 else 0 end)::bigint as down_count,
    coalesce(
      round(avg(case when l.status = 'UP' then l.response_ms end))::int,
      0
    ) as avg_response_ms
  -- Filter by website_id directly — no join to routes any more.
  from public.monitoring_logs l
  where l.website_id = p_website_id
    and l.checked_at > now() - interval '24 hours'
  group by date_trunc('hour', l.checked_at)
  order by hour_start;
$$;

grant execute on function public.hourly_uptime_for_website(uuid)
  to authenticated, anon;

-- Refresh the planner stats with the new column distribution.
analyze public.monitoring_logs;

notify pgrst, 'reload schema';
