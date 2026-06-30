/*
 * Covering index on dbo.hwm_routes (is_active, last_status).
 *
 * Why this exists:
 *   The cron daemon's startup scan and a handful of dashboard reads
 *   filter `routes` by (is_active, last_status) with NO website_id
 *   predicate. The existing hwm_idx_routes_website_id_active (from
 *   migration 002) leads with website_id, so SQL Server can't seek
 *   into it for these queries — it falls back to scanning the heap.
 *   Observed at ~5.2 s in a fresh-cache run:
 *
 *     [db] slow query (5178ms): select * from "routes"
 *                               where "is_active" = @1 and "last_status" = @2
 *
 *   With a leading (is_active, last_status) index plus INCLUDE on
 *   every other column the table holds, the query becomes an index
 *   seek with no bookmark lookups — single-digit milliseconds even on
 *   the 107k-row table.
 *
 * Why "covering":
 *   The hot query is `select *`, so a plain key-only index would still
 *   force one bookmark lookup per matched row. Including every non-key
 *   column makes the index truly covering — the query never visits the
 *   heap. INCLUDE columns don't take key-column overhead and don't
 *   affect order, so this is the cheapest way to eliminate lookups.
 *
 * Why not just extend the existing index:
 *   Different leading column would change which queries can seek into
 *   it. Adding another non-clustered index alongside is cleaner — the
 *   two cover orthogonal predicate patterns:
 *     hwm_idx_routes_website_id_active          — WHERE website_id = ?
 *     hwm_idx_routes_is_active_last_status      — WHERE is_active AND last_status
 *
 * Trade-off:
 *   Every INSERT/UPDATE on the included columns now writes to both
 *   indexes. The monitor sweep updates `last_checked_at` on every
 *   probe (~3k/min), so this adds a few microseconds per update.
 *   Negligible against the seconds saved on the read side.
 *
 * Apply once:
 *   npm run db:apply -- db/migrations/012_routes_is_active_last_status_index.sql
 */

SET NOCOUNT ON;
GO

-- ONLINE = ON would let the build run without blocking writes, but
-- it's an Enterprise-only feature and this instance is SQL Server
-- Express (Admin\SQLEXPRESS). The offline build briefly locks dbo.hwm_routes
-- while it scans 107k rows — typically 2-4 s on this hardware. Monitor
-- writes during that window will queue and complete once the index is
-- ready; no data loss, just a small write latency blip.
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'hwm_idx_routes_is_active_last_status'
      AND object_id = OBJECT_ID(N'dbo.hwm_routes')
)
BEGIN
    CREATE NONCLUSTERED INDEX hwm_idx_routes_is_active_last_status
        ON dbo.hwm_routes (is_active, last_status)
        INCLUDE (website_id, path, last_checked_at, created_at)
        WITH (MAXDOP = 2);
    PRINT 'created hwm_idx_routes_is_active_last_status';
END
ELSE
BEGIN
    PRINT 'hwm_idx_routes_is_active_last_status already exists — skipping';
END
GO
