/*
 * Fix for migration 007's lock-contention regression.
 *
 * The first version of dbo.hwm_refresh_website_uptime_stats only put
 * READUNCOMMITTED on monitoring_logs. The aggregation also reads
 * dbo.hwm_routes and dbo.hwm_websites, and under default isolation those reads
 * take shared (S) row/page locks for the duration of the proc.
 *
 * While the proc is running (5–47s on this fleet), the monitor sweep's
 * single-row UPDATEs against `routes` queue behind those S locks.
 * `update routes set last_checked_at = ?` jumps from <100 ms to 2–4 s,
 * the in-process `monitorInFlight` guard never releases, and the
 * sweep silently stops making progress.
 *
 * Fix:
 *   1. Add WITH (READUNCOMMITTED) to the routes/websites reads so the
 *      proc never blocks the monitor's writers.
 *   2. Cap parallelism (MAXDOP 2) so the proc doesn't dominate the
 *      machine while it's running.
 *
 * Trade-off: dirty reads on routes/websites are fine here — the cache
 * is recomputed every 5 minutes anyway, so any inconsistency a NOLOCK
 * pulls in is corrected on the next tick.
 *
 * Apply once:
 *   npm run db:apply -- db/migrations/008_uptime_stats_cache_nolock.sql
 */

SET NOCOUNT ON;
GO

CREATE OR ALTER PROCEDURE dbo.hwm_refresh_website_uptime_stats
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    DECLARE @cutoff DATETIME2(3) = DATEADD(hour, -24, SYSUTCDATETIME());

    -- (a) Per-route aggregates over the last 24h. NOLOCK is fine — a
    -- log row mid-insert at refresh time will be picked up on the next
    -- tick, and the dashboard's 24h rolling number tolerates that.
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
    GROUP BY l.route_id
    OPTION (MAXDOP 2);

    -- (b) Per-website rollup. NOLOCK on routes + websites is the
    -- regression fix — without it, the monitor's UPDATE writes to
    -- `routes` block on the S locks this aggregation acquires.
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
    FROM dbo.hwm_websites w WITH (READUNCOMMITTED)
    LEFT JOIN dbo.hwm_routes r WITH (READUNCOMMITTED) ON r.website_id = w.id
    LEFT JOIN #per_route pr                      ON pr.route_id  = r.id
    GROUP BY w.id, w.user_id
    OPTION (MAXDOP 2);

    -- (c) Swap cache contents atomically. The cache table itself is
    -- only touched here, so concurrent readers see either the
    -- previous snapshot or the new one — never empty.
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

PRINT 'refresh_website_uptime_stats patched with NOLOCK + MAXDOP 2.';
GO
