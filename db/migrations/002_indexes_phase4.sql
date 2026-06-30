/*
 * Indexes supporting the queries added in Phase 4 — alerts export,
 * alert-context stitching, monitoring-log lookup, latest-check
 * aggregate, recent-build dashboard panels, and the SEO notifications
 * feed.
 *
 * All CREATE INDEX statements are guarded with `IF NOT EXISTS` style
 * checks so the migration is safe to re-run. Naming follows the
 * convention `idx_<table>_<columns>`.
 *
 * To apply:
 *   sqlcmd -S <host> -U <user> -P <pass> -d <db> -i db/migrations/002_indexes_phase4.sql
 *
 * Or, in PowerShell, with the project's existing env vars:
 *   sqlcmd -S $env:MSSQL_SERVER -U $env:MSSQL_USER -P $env:MSSQL_PASSWORD `
 *          -d $env:MSSQL_DATABASE -i db/migrations/002_indexes_phase4.sql
 */

SET NOCOUNT ON;
GO

-- ── alerts ────────────────────────────────────────────────────────────
-- Used by:
--   listAlertsForExport         WHERE type IN (...) AND created_at >= ?
--                               [AND route_id IN (...)] ORDER BY created_at DESC
--   listAlertsPage              ORDER BY created_at DESC OFFSET FETCH
--   notifyLongDownAlerts        WHERE type='DOWN' AND slack_notified_at IS NULL
--                               AND created_at < cutoff
--
-- A composite (type, created_at DESC) is the workhorse: it covers the
-- export and the dashboard list directly. The partial-style filtered
-- index on slack_notified_at IS NULL keeps the long-down query reading
-- a tiny set instead of scanning the whole alerts history.
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'hwm_idx_alerts_type_created_at'
      AND object_id = OBJECT_ID(N'dbo.hwm_alerts')
)
BEGIN
    CREATE NONCLUSTERED INDEX hwm_idx_alerts_type_created_at
        ON dbo.hwm_alerts (type, created_at DESC)
        INCLUDE (route_id, message, email_sent, slack_notified_at);
    PRINT 'created hwm_idx_alerts_type_created_at';
END
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'hwm_idx_alerts_pending_slack_notify'
      AND object_id = OBJECT_ID(N'dbo.hwm_alerts')
)
BEGIN
    -- Filtered index: only rows we still might Slack about. The
    -- predicate is sargable for the long-down notifier's WHERE clause.
    CREATE NONCLUSTERED INDEX hwm_idx_alerts_pending_slack_notify
        ON dbo.hwm_alerts (created_at)
        INCLUDE (id, route_id, message, type)
        WHERE slack_notified_at IS NULL AND type = 'DOWN';
    PRINT 'created hwm_idx_alerts_pending_slack_notify';
END
GO

-- ── monitoring_logs ───────────────────────────────────────────────────
-- Used by:
--   getMonitoringLogsForRoutesInWindow  WHERE route_id IN (...)
--                                       AND checked_at BETWEEN ? AND ?
--   listLogsPage                        ORDER BY checked_at DESC
--
-- (route_id, checked_at) is far more selective than checked_at alone
-- because route_id is the lead filter for the alert-context join. The
-- INCLUDE list is everything that page renders — keeps the query as a
-- pure index scan.
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'hwm_idx_monitoring_logs_route_checked'
      AND object_id = OBJECT_ID(N'dbo.hwm_monitoring_logs')
)
BEGIN
    CREATE NONCLUSTERED INDEX hwm_idx_monitoring_logs_route_checked
        ON dbo.hwm_monitoring_logs (route_id, checked_at DESC)
        INCLUDE (status, status_code, response_ms, error_message);
    PRINT 'created hwm_idx_monitoring_logs_route_checked';
END
GO

-- ── routes ────────────────────────────────────────────────────────────
-- Used by:
--   listRouteIdsForWebsite      WHERE website_id = ?
--   listRoutes                  WHERE website_id = ?
--   getLatestCheckByWebsite     GROUP BY website_id (the per-site MAX)
--
-- The (website_id) index alone is enough; we INCLUDE the columns the
-- aggregate / list reads so the query never visits the heap.
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'hwm_idx_routes_website_id_active'
      AND object_id = OBJECT_ID(N'dbo.hwm_routes')
)
BEGIN
    CREATE NONCLUSTERED INDEX hwm_idx_routes_website_id_active
        ON dbo.hwm_routes (website_id, is_active)
        INCLUDE (id, path, last_status, last_checked_at);
    PRINT 'created hwm_idx_routes_website_id_active';
END
GO

-- ── compat_builds ─────────────────────────────────────────────────────
-- Used by:
--   listRecentBuilds            WHERE website_id=? ORDER BY started_at DESC
--   getBuildById                WHERE id=? AND website_id=?
--   claimNextQueuedBuild        WHERE status='queued' ORDER BY started_at
--
-- Two indexes — one for the listing, one for the claim. Both small.
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'hwm_idx_compat_builds_website_started'
      AND object_id = OBJECT_ID(N'dbo.hwm_compat_builds')
)
BEGIN
    CREATE NONCLUSTERED INDEX hwm_idx_compat_builds_website_started
        ON dbo.hwm_compat_builds (website_id, started_at DESC);
    PRINT 'created hwm_idx_compat_builds_website_started';
END
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'hwm_idx_compat_builds_queued'
      AND object_id = OBJECT_ID(N'dbo.hwm_compat_builds')
)
BEGIN
    CREATE NONCLUSTERED INDEX hwm_idx_compat_builds_queued
        ON dbo.hwm_compat_builds (started_at)
        WHERE status = 'queued';
    PRINT 'created hwm_idx_compat_builds_queued';
END
GO

-- ── seo_audits ────────────────────────────────────────────────────────
-- Used by:
--   listFinishedAuditsSince     WHERE status IN ('done','failed')
--                               AND finished_at > ?
--                               ORDER BY finished_at DESC
--   listRecentAudits            WHERE website_id=? ORDER BY started_at DESC
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'hwm_idx_seo_audits_status_finished'
      AND object_id = OBJECT_ID(N'dbo.hwm_seo_audits')
)
BEGIN
    CREATE NONCLUSTERED INDEX hwm_idx_seo_audits_status_finished
        ON dbo.hwm_seo_audits (status, finished_at DESC)
        INCLUDE (id, website_id, score, pages_scanned);
    PRINT 'created hwm_idx_seo_audits_status_finished';
END
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'hwm_idx_seo_audits_website_started'
      AND object_id = OBJECT_ID(N'dbo.hwm_seo_audits')
)
BEGIN
    CREATE NONCLUSTERED INDEX hwm_idx_seo_audits_website_started
        ON dbo.hwm_seo_audits (website_id, started_at DESC);
    PRINT 'created hwm_idx_seo_audits_website_started';
END
GO

-- ── seo_issues ────────────────────────────────────────────────────────
-- Used by:
--   getIssuesForAudit           WHERE audit_id=? ORDER BY severity, category
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'hwm_idx_seo_issues_audit'
      AND object_id = OBJECT_ID(N'dbo.hwm_seo_issues')
)
BEGIN
    CREATE NONCLUSTERED INDEX hwm_idx_seo_issues_audit
        ON dbo.hwm_seo_issues (audit_id, severity, category);
    PRINT 'created hwm_idx_seo_issues_audit';
END
GO

PRINT 'phase 4 index migration complete.';
GO
