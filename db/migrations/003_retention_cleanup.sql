/*
 * Monitoring data retention — MSSQL counterpart to the Postgres
 * `run_monitoring_cleanup()` function (Supabase migration 022).
 *
 * Retention policy (matches the Postgres side line-for-line):
 *   * UP   monitoring_logs     → 24 hours
 *   * DOWN monitoring_logs     → 7 days
 *   * RECOVERED alerts         → 24 hours
 *   * DOWN  alerts             → 90 days
 *
 * Each DELETE runs in 100K-row batches so the transaction log
 * stays small and other writers don't block on lock escalation.
 * The procedure returns one row per scope with the count deleted —
 * useful for logging / monitoring the cleanup itself.
 *
 * Apply once:
 *   npm run db:apply db/migrations/003_retention_cleanup.sql
 *
 * Run on demand:
 *   npm run db:cleanup
 *
 * Schedule (production): set up a SQL Agent job, Windows Task
 * Scheduler entry, or systemd-timer that runs `npm run db:cleanup`
 * every hour. See docs/DEPLOYMENT.md §Retention scheduling.
 */

SET NOCOUNT ON;
GO

CREATE OR ALTER PROCEDURE dbo.hwm_run_monitoring_cleanup
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @batchSize INT = 100000;
    DECLARE @deleted   BIGINT;
    DECLARE @scope     NVARCHAR(64);

    -- Output collector — one row per scope.
    DECLARE @result TABLE (
        scope        NVARCHAR(64) NOT NULL,
        deleted_rows BIGINT       NOT NULL
    );

    -- ── monitoring_logs · UP · older than 24h ────────────────────────
    SET @scope = 'monitoring_logs.UP';
    DECLARE @cutoffUp DATETIME2(3) = DATEADD(hour, -24, SYSUTCDATETIME());
    DECLARE @totalUp BIGINT = 0;
    WHILE 1 = 1
    BEGIN
        DELETE TOP (@batchSize) FROM dbo.hwm_monitoring_logs
            WHERE status = 'UP' AND checked_at < @cutoffUp;
        SET @deleted = @@ROWCOUNT;
        SET @totalUp += @deleted;
        IF @deleted < @batchSize BREAK;
    END
    INSERT INTO @result(scope, deleted_rows) VALUES (@scope, @totalUp);

    -- ── monitoring_logs · DOWN · older than 7d ───────────────────────
    SET @scope = 'monitoring_logs.DOWN';
    DECLARE @cutoffDown DATETIME2(3) = DATEADD(day, -7, SYSUTCDATETIME());
    DECLARE @totalDown BIGINT = 0;
    WHILE 1 = 1
    BEGIN
        DELETE TOP (@batchSize) FROM dbo.hwm_monitoring_logs
            WHERE status = 'DOWN' AND checked_at < @cutoffDown;
        SET @deleted = @@ROWCOUNT;
        SET @totalDown += @deleted;
        IF @deleted < @batchSize BREAK;
    END
    INSERT INTO @result(scope, deleted_rows) VALUES (@scope, @totalDown);

    -- ── alerts · RECOVERED · older than 24h ──────────────────────────
    SET @scope = 'alerts.RECOVERED';
    DECLARE @cutoffRec DATETIME2(3) = DATEADD(hour, -24, SYSUTCDATETIME());
    DECLARE @totalRec BIGINT = 0;
    WHILE 1 = 1
    BEGIN
        DELETE TOP (@batchSize) FROM dbo.hwm_alerts
            WHERE type = 'RECOVERED' AND created_at < @cutoffRec;
        SET @deleted = @@ROWCOUNT;
        SET @totalRec += @deleted;
        IF @deleted < @batchSize BREAK;
    END
    INSERT INTO @result(scope, deleted_rows) VALUES (@scope, @totalRec);

    -- ── alerts · DOWN · older than 90d ───────────────────────────────
    SET @scope = 'alerts.DOWN';
    DECLARE @cutoffAlert DATETIME2(3) = DATEADD(day, -90, SYSUTCDATETIME());
    DECLARE @totalAlert BIGINT = 0;
    WHILE 1 = 1
    BEGIN
        DELETE TOP (@batchSize) FROM dbo.hwm_alerts
            WHERE type = 'DOWN' AND created_at < @cutoffAlert;
        SET @deleted = @@ROWCOUNT;
        SET @totalAlert += @deleted;
        IF @deleted < @batchSize BREAK;
    END
    INSERT INTO @result(scope, deleted_rows) VALUES (@scope, @totalAlert);

    -- Return a single result set — caller logs it.
    SELECT scope, deleted_rows FROM @result ORDER BY scope;
END
GO

PRINT 'run_monitoring_cleanup procedure created.';
GO
