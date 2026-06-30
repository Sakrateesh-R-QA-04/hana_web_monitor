-- Restore the standalone (checked_at DESC) index that migration 019
-- prematurely dropped.
--
-- Migration 019 added a composite (website_id, checked_at DESC) index
-- for per-site queries and dropped logs_checked_at_desc_idx claiming
-- "the new composite is strictly better for our access patterns".
-- That was wrong — the global Logs page (/dashboard/logs) shows logs
-- across ALL sites with no website_id filter, just
--   ORDER BY checked_at DESC LIMIT 50
-- so the composite index isn't usable (the leading column is wrong).
-- Without a bare (checked_at DESC) index the query falls back to a
-- sequential scan or a costly index merge and trips the 8s
-- statement_timeout (Postgres 57014). Empty page is the symptom.
--
-- Re-creating both indexes is fine — they're complementary, not
-- redundant. Storage cost is small relative to monitoring_logs itself.
-- The global page uses the bare index; per-site pages use the composite.

create index if not exists logs_checked_at_desc_idx
  on public.monitoring_logs (checked_at desc);

analyze public.monitoring_logs;

notify pgrst, 'reload schema';
