/*
 * Materialized cache for the dashboard's website-level uptime numbers.
 *
 * The previous design read from a VIEW (`dbo.website_uptime_stats`) that
 * left-joined `monitoring_logs` filtered to the last 24h on every
 * dashboard load. At fleet scale that aggregation crossed
 * MSSQL_REQUEST_TIMEOUT_MS (60s) and the OverviewPage hung.
 *
 * This migration replaces the on-demand aggregation with a small cache
 * table + a stored procedure that refreshes it. The cron daemon calls
 * the proc every couple of minutes; the dashboard reads the cache.
 *
 * Trade-off: cache staleness is bounded by the refresh cadence (~2 min).
 * The dashboard already shows "rolling 24h" numbers, so that's fine.
 *
 * Apply once:
 *   npm run db:apply -- db/migrations/007_uptime_stats_cache.sql
 *
 * Refresh on demand:
 *   EXEC dbo.hwm_refresh_website_uptime_stats;
 */

SET NOCOUNT ON;
GO

-- 1. Cache table — one row per website. Column shapes match the view
-- that `getWebsiteStats()` previously read, so the service layer only
-- swaps the FROM clause.
IF NOT EXISTS (
    SELECT 1 FROM sys.tables
    WHERE name = 'hwm_website_uptime_stats_cache' AND schema_id = SCHEMA_ID('dbo')
)
BEGIN
    CREATE TABLE dbo.hwm_website_uptime_stats_cache (
        website_id          UNIQUEIDENTIFIER NOT NULL
            CONSTRAINT pk_website_uptime_stats_cache PRIMARY KEY,
        user_id             UNIQUEIDENTIFIER NOT NULL,
        uptime_24h          DECIMAL(5, 2)    NOT NULL DEFAULT 0,
        avg_response_ms_24h INT              NOT NULL DEFAULT 0,
        checks_24h          BIGINT           NOT NULL DEFAULT 0,
        route_count         INT              NOT NULL DEFAULT 0,
        routes_down         INT              NOT NULL DEFAULT 0,
        computed_at         DATETIME2(3)     NOT NULL
            CONSTRAINT df_website_uptime_stats_cache_computed DEFAULT SYSUTCDATETIME()
    );
    PRINT 'created table dbo.hwm_website_uptime_stats_cache';
END
ELSE
BEGIN
    PRINT 'dbo.hwm_website_uptime_stats_cache already exists — skipping CREATE';
END
GO

-- 2. Refresh procedure. Two-step aggregation — same approach as the
-- Postgres `route_uptime_stats → website_uptime_stats` fix in
-- supabase/migrations/012, but with explicit temp tables so the
-- optimiser doesn't materialise the intermediate twice.
--
-- Steps:
--   a) Pre-aggregate monitoring_logs (last 24h) per route into #per_route.
--      Single index seek on hwm_idx_monitoring_logs_route_checked.
--   b) Join routes + websites + #per_route, GROUP BY website, write
--      into a temp result table.
--   c) Atomically replace the cache contents in one transaction so
--      readers never see an empty table mid-refresh.
CREATE OR ALTER PROCEDURE dbo.hwm_refresh_website_uptime_stats
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    DECLARE @cutoff DATETIME2(3) = DATEADD(hour, -24, SYSUTCDATETIME());

    -- (a) Per-route aggregates over the last 24h. Empty rows for routes
    -- with no logs in the window are handled later via LEFT JOIN.
    IF OBJECT_ID('tempdb..#per_route') IS NOT NULL DROP TABLE #per_route;
    CREATE TABLE #per_route (
        route_id            UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        up_checks_24h       BIGINT           NOT NULL,
        checks_24h          BIGINT           NOT NULL,
        avg_response_ms_24h INT              NOT NULL
    );

    INSERT INTO #per_route (route_id, up_checks_24h, checks_24h, avg_response_ms_24h)
    SELECT
        l.route_id,
        SUM(CASE WHEN l.status = 'UP' THEN 1 ELSE 0 END),
        COUNT_BIG(*),
        ISNULL(AVG(CASE WHEN l.status = 'UP' THEN l.response_ms END), 0)
    FROM dbo.hwm_monitoring_logs l WITH (READUNCOMMITTED)
    WHERE l.checked_at > @cutoff
    GROUP BY l.route_id;

    -- (b) Per-website rollup. Weighted uptime = SUM(up) / SUM(total)
    -- across routes — mathematically equivalent to recomputing from
    -- raw logs at this level but cheaper.
    IF OBJECT_ID('tempdb..#per_site') IS NOT NULL DROP TABLE #per_site;
    CREATE TABLE #per_site (
        website_id          UNIQUEIDENTIFIER NOT NULL PRIMARY KEY,
        user_id             UNIQUEIDENTIFIER NOT NULL,
        uptime_24h          DECIMAL(5, 2)    NOT NULL,
        avg_response_ms_24h INT              NOT NULL,
        checks_24h          BIGINT           NOT NULL,
        route_count         INT              NOT NULL,
        routes_down         INT              NOT NULL
    );

    INSERT INTO #per_site
    SELECT
        w.id AS website_id,
        w.user_id,
        CAST(
            CASE
                WHEN ISNULL(SUM(pr.checks_24h), 0) = 0 THEN 0
                ELSE ROUND(100.0 * SUM(ISNULL(pr.up_checks_24h, 0))
                                 / NULLIF(SUM(pr.checks_24h), 0), 2)
            END
            AS DECIMAL(5, 2)
        ) AS uptime_24h,
        ISNULL(
            CAST(AVG(NULLIF(pr.avg_response_ms_24h, 0)) AS INT),
            0
        ) AS avg_response_ms_24h,
        ISNULL(SUM(pr.checks_24h), 0) AS checks_24h,
        COUNT(DISTINCT r.id) AS route_count,
        COUNT(DISTINCT
              CASE WHEN r.last_status = 'DOWN' AND r.is_active = 1 THEN r.id END
        ) AS routes_down
    FROM dbo.hwm_websites w
    LEFT JOIN dbo.hwm_routes r       ON r.website_id = w.id
    LEFT JOIN #per_route pr      ON pr.route_id  = r.id
    GROUP BY w.id, w.user_id;

    -- (c) Swap cache contents atomically. Readers see either the
    -- previous snapshot or the new one — never an empty / half-written
    -- table. TRUNCATE + INSERT is cheaper than MERGE here because the
    -- cache is small (one row per website) and entirely recomputed.
    BEGIN TRAN;
        TRUNCATE TABLE dbo.hwm_website_uptime_stats_cache;
        INSERT INTO dbo.hwm_website_uptime_stats_cache
            (website_id, user_id, uptime_24h, avg_response_ms_24h,
             checks_24h, route_count, routes_down, computed_at)
        SELECT
            website_id, user_id, uptime_24h, avg_response_ms_24h,
            checks_24h, route_count, routes_down, SYSUTCDATETIME()
        FROM #per_site;
    COMMIT TRAN;

    DROP TABLE #per_route;
    DROP TABLE #per_site;
END
GO

PRINT 'refresh_website_uptime_stats procedure created.';
GO

-- 3. Seed the cache once so the dashboard works immediately after the
-- migration, before the cron daemon's first tick. Safe to re-run.
EXEC dbo.hwm_refresh_website_uptime_stats;
PRINT 'website_uptime_stats_cache seeded.';
GO
