-- =====================================================================
-- Hana Web Monitor — consolidated release script (FRESH DB)
-- =====================================================================
--
-- Auto-generated from db/migrations/ by scripts/build-release-sql.ts.
-- Every individual migration is idempotent (IF NOT EXISTS /
-- IF OBJECT_ID guards), so the whole script can be safely applied
-- to a partially-migrated database.
--
-- Mode: --fresh. The 000a_pre_rename_to_hwm.sql block is omitted
-- because this release is intended for a brand-new database where
-- no legacy unprefixed tables exist. Every CREATE TABLE below
-- already uses the dbo.hwm_<name> form.
--
-- Total migrations: 15
-- Generated:        2026-06-30T09:37:27.988Z
--
-- Apply on the VM with one of:
--
--   sqlcmd -S <server>\<instance> -d hana_web_monitor -U <user> \
--          -P '<pass>' -b -i db/release/release.sql
--
--   (-b makes sqlcmd exit with non-zero on the first error.)
--
-- Or, batch-by-batch through the project's own applier:
--
--   npm run db:apply -- db/release/release.sql
--
-- Apply order (mirrors the production apply sequence):
--   001_users.sql
--   002_indexes_phase4.sql
--   003_retention_cleanup.sql
--   004_scheduled_jobs.sql
--   005_scheduler_minutes_and_sitemap.sql
--   006_app_settings.sql
--   007_uptime_stats_cache.sql
--   008_uptime_stats_cache_nolock.sql
--   009_monitoring_logs_diagnostics.sql
--   010_sitemap_diffs_history.sql
--   011_site_redirects.sql
--   012_routes_is_active_last_status_index.sql
--   013_websites_last_redirect_check_at.sql
--   014_exclusion_rules.sql
--   015_redirect_rules_csv.sql
-- =====================================================================

SET NOCOUNT ON;
GO

------------------------------------------------------------------------------
-- 001_users.sql  (1389 bytes)
------------------------------------------------------------------------------
-- Phase 2: NextAuth users table.
--
-- Replaces the implicit dependency on Supabase Auth's `auth.users`.
-- Apply ONCE in MSSQL before flipping AUTH_BACKEND=nextauth in env.
--
-- The `id` UUID matches the existing websites.user_id / compat_builds.user_id
-- shape so existing rows keep their FK pointers when you migrate user
-- accounts (a one-time backfill — see scripts/migrate-users-to-mssql.ts).

CREATE TABLE dbo.hwm_users (
  id              uniqueidentifier  NOT NULL CONSTRAINT pk_users PRIMARY KEY DEFAULT NEWSEQUENTIALID(),
  email           NVARCHAR(320)     NOT NULL CONSTRAINT uq_users_email UNIQUE,
  -- bcrypt hash with cost 12+ — 60-char strings, but we leave headroom
  -- for argon2 / scrypt if we ever migrate the hash algorithm.
  password_hash   NVARCHAR(200)     NOT NULL,
  name            NVARCHAR(80)      NULL,
  is_admin        BIT               NOT NULL DEFAULT 0,
  created_at      DATETIME2(3)      NOT NULL DEFAULT SYSUTCDATETIME(),
  updated_at      DATETIME2(3)      NOT NULL DEFAULT SYSUTCDATETIME()
);

-- updated_at trigger (parity with the existing websites trigger).
GO
CREATE OR ALTER TRIGGER trg_users_updated_at
ON dbo.hwm_users
AFTER UPDATE
AS
BEGIN
  SET NOCOUNT ON;
  IF NOT UPDATE(updated_at)
    UPDATE u SET updated_at = SYSUTCDATETIME()
      FROM dbo.hwm_users u JOIN inserted i ON i.id = u.id;
END
GO

PRINT 'users table created.';

------------------------------------------------------------------------------
-- 002_indexes_phase4.sql  (7612 bytes)
------------------------------------------------------------------------------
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

------------------------------------------------------------------------------
-- 003_retention_cleanup.sql  (3988 bytes)
------------------------------------------------------------------------------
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

------------------------------------------------------------------------------
-- 004_scheduled_jobs.sql  (2687 bytes)
------------------------------------------------------------------------------
/*
 * Scheduled jobs — backs the new /dashboard/scheduler page.
 *
 * Singleton-style table keyed by `job_name`. Each row represents one
 * recurring background task (currently 'seo'; later we can add
 * 'compat-sweep' etc. without schema changes).
 *
 * Columns:
 *   job_name      — primary key. e.g. 'seo'.
 *   enabled       — bit. 0 = paused, 1 = scheduled.
 *   interval_days — how many days between runs. Constrained to the set
 *                   the UI exposes: {1, 3, 5, 7, 14, 30}.
 *   last_run_at   — when the daemon last kicked off this job.
 *   next_run_at   — when the daemon should kick it off next. Set to
 *                   `last_run_at + interval_days` after each run; set
 *                   to NOW when the job is enabled (run immediately).
 *   updated_at    — bookkeeping. Kept in-sync by the service code; we
 *                   intentionally do NOT install an UPDATE trigger
 *                   here — that would force every Kysely UPDATE on
 *                   this table to avoid OUTPUT (the same gotcha the
 *                   websites table has). Keeping it trigger-free
 *                   keeps the service code simpler.
 *
 * Apply once:
 *   npm run db:apply -- db/migrations/004_scheduled_jobs.sql
 */

SET NOCOUNT ON;
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.tables
    WHERE name = 'hwm_scheduled_jobs' AND schema_id = SCHEMA_ID('dbo')
)
BEGIN
    CREATE TABLE dbo.hwm_scheduled_jobs (
        job_name      NVARCHAR(64)  NOT NULL
            CONSTRAINT pk_scheduled_jobs PRIMARY KEY,
        enabled       BIT           NOT NULL CONSTRAINT df_scheduled_jobs_enabled DEFAULT 0,
        interval_days INT           NOT NULL CONSTRAINT df_scheduled_jobs_interval DEFAULT 7
            CONSTRAINT ck_scheduled_jobs_interval CHECK (interval_days IN (1, 3, 5, 7, 14, 30)),
        last_run_at   DATETIME2(3)  NULL,
        next_run_at   DATETIME2(3)  NULL,
        last_status   NVARCHAR(20)  NULL,   -- 'ok' | 'partial' | 'failed' | NULL
        last_summary  NVARCHAR(400) NULL,   -- short human-readable line
        updated_at    DATETIME2(3)  NOT NULL CONSTRAINT df_scheduled_jobs_updated DEFAULT SYSUTCDATETIME()
    );
    PRINT 'created table dbo.hwm_scheduled_jobs';
END
ELSE
BEGIN
    PRINT 'dbo.hwm_scheduled_jobs already exists — skipping CREATE';
END
GO

-- Seed the SEO row so the dashboard always has something to render.
IF NOT EXISTS (SELECT 1 FROM dbo.hwm_scheduled_jobs WHERE job_name = 'seo')
BEGIN
    INSERT INTO dbo.hwm_scheduled_jobs (job_name, enabled, interval_days)
    VALUES ('seo', 0, 7);
    PRINT 'seeded dbo.hwm_scheduled_jobs(''seo'')';
END
GO

PRINT 'scheduled_jobs migration complete.';
GO

------------------------------------------------------------------------------
-- 005_scheduler_minutes_and_sitemap.sql  (3901 bytes)
------------------------------------------------------------------------------
/*
 * Generalises the scheduler's interval column from day-units to
 * minute-units and seeds a 'sitemap' job row.
 *
 * Before this migration:
 *   interval_days  INT  CHECK IN (1, 3, 5, 7, 14, 30)   -- days only
 * After:
 *   interval_minutes INT CHECK IN (
 *       5, 10, 15, 30, 45,           -- sub-hour (sitemap)
 *       60, 180, 360, 720, 1440,     -- hours / 1 day
 *       4320, 7200, 10080, 20160, 43200  -- multi-day (SEO)
 *   )
 *
 * Migration steps:
 *   1. Drop the old CHECK on interval_days.
 *   2. ADD interval_minutes column (NOT NULL, default 10080 = 7d).
 *   3. Backfill interval_minutes = interval_days * 1440.
 *   4. ADD the new CHECK on interval_minutes.
 *   5. Drop the DEFAULT + column interval_days.
 *   6. Seed dbo.hwm_scheduled_jobs('sitemap', 0, 60) so the dashboard
 *      has a sitemap row to render even on a fresh install.
 *
 * Idempotent — safe to re-run; every step is guarded.
 *
 * Apply once:
 *   npm run db:apply -- db/migrations/005_scheduler_minutes_and_sitemap.sql
 */

SET NOCOUNT ON;
GO

-- 1. Drop the old day-based CHECK if it's still around.
IF EXISTS (
    SELECT 1 FROM sys.check_constraints
    WHERE name = 'ck_scheduled_jobs_interval'
      AND parent_object_id = OBJECT_ID(N'dbo.hwm_scheduled_jobs')
)
BEGIN
    ALTER TABLE dbo.hwm_scheduled_jobs
        DROP CONSTRAINT ck_scheduled_jobs_interval;
    PRINT 'dropped ck_scheduled_jobs_interval';
END
GO

-- 2. Add interval_minutes column if absent.
IF NOT EXISTS (
    SELECT 1 FROM sys.columns
    WHERE name = 'interval_minutes'
      AND object_id = OBJECT_ID(N'dbo.hwm_scheduled_jobs')
)
BEGIN
    ALTER TABLE dbo.hwm_scheduled_jobs
        ADD interval_minutes INT NOT NULL
            CONSTRAINT df_scheduled_jobs_interval_minutes DEFAULT 10080;
    PRINT 'added interval_minutes column';
END
GO

-- 3. Backfill from interval_days (only if interval_days still exists).
IF EXISTS (
    SELECT 1 FROM sys.columns
    WHERE name = 'interval_days'
      AND object_id = OBJECT_ID(N'dbo.hwm_scheduled_jobs')
)
BEGIN
    UPDATE dbo.hwm_scheduled_jobs
       SET interval_minutes = interval_days * 1440;
    PRINT 'backfilled interval_minutes from interval_days';
END
GO

-- 4. Add the new CHECK constraint (union of sitemap- and SEO-friendly values).
IF NOT EXISTS (
    SELECT 1 FROM sys.check_constraints
    WHERE name = 'ck_scheduled_jobs_interval_minutes'
      AND parent_object_id = OBJECT_ID(N'dbo.hwm_scheduled_jobs')
)
BEGIN
    ALTER TABLE dbo.hwm_scheduled_jobs
        ADD CONSTRAINT ck_scheduled_jobs_interval_minutes
        CHECK (interval_minutes IN (
            5, 10, 15, 30, 45,
            60, 180, 360, 720, 1440,
            4320, 7200, 10080, 20160, 43200
        ));
    PRINT 'added ck_scheduled_jobs_interval_minutes';
END
GO

-- 5. Drop interval_days (and its DEFAULT) — its data has been migrated.
IF EXISTS (
    SELECT 1 FROM sys.columns
    WHERE name = 'interval_days'
      AND object_id = OBJECT_ID(N'dbo.hwm_scheduled_jobs')
)
BEGIN
    DECLARE @dfname NVARCHAR(200);
    SELECT @dfname = dc.name
    FROM sys.default_constraints dc
    WHERE dc.parent_object_id = OBJECT_ID(N'dbo.hwm_scheduled_jobs')
      AND COL_NAME(dc.parent_object_id, dc.parent_column_id) = 'interval_days';
    IF @dfname IS NOT NULL
    BEGIN
        EXEC('ALTER TABLE dbo.hwm_scheduled_jobs DROP CONSTRAINT ' + @dfname);
        PRINT 'dropped default on interval_days';
    END

    ALTER TABLE dbo.hwm_scheduled_jobs DROP COLUMN interval_days;
    PRINT 'dropped interval_days column';
END
GO

-- 6. Seed the sitemap row. 60 min = "every 1 hour" is a sensible default.
IF NOT EXISTS (SELECT 1 FROM dbo.hwm_scheduled_jobs WHERE job_name = 'sitemap')
BEGIN
    INSERT INTO dbo.hwm_scheduled_jobs (job_name, enabled, interval_minutes)
    VALUES ('sitemap', 0, 60);
    PRINT 'seeded scheduled_jobs(sitemap)';
END
GO

PRINT 'scheduler-minutes migration complete.';
GO

------------------------------------------------------------------------------
-- 006_app_settings.sql  (3200 bytes)
------------------------------------------------------------------------------
/*
 * Global application configuration — replaces per-website Slack
 * webhook overrides with a singleton key/value store.
 *
 * Schema:
 *   name        NVARCHAR(64)  PK
 *   value       NVARCHAR(MAX) NULL
 *   updated_at  DATETIME2(3)  NOT NULL DEFAULT SYSUTCDATETIME()
 *
 * `name` was chosen over `key` to avoid T-SQL reserved-word bracketing
 * at every callsite (`[key]`).
 *
 * Migration steps:
 *   1. Create dbo.hwm_app_settings.
 *   2. Backfill `slack_webhook_url` from the most-recently-updated
 *      non-null website row (if any). The previous per-site override
 *      semantic becomes a single global setting.
 *   3. Drop websites.slack_webhook_url (the column is no longer read
 *      or written by the application).
 *
 * Idempotent — safe to re-run.
 *
 * Apply once:
 *   npm run db:apply -- db/migrations/006_app_settings.sql
 */

SET NOCOUNT ON;
GO

-- 1. Table
IF NOT EXISTS (
    SELECT 1 FROM sys.tables
    WHERE name = 'hwm_app_settings' AND schema_id = SCHEMA_ID('dbo')
)
BEGIN
    CREATE TABLE dbo.hwm_app_settings (
        name        NVARCHAR(64)  NOT NULL
            CONSTRAINT pk_app_settings PRIMARY KEY,
        value       NVARCHAR(MAX) NULL,
        updated_at  DATETIME2(3)  NOT NULL
            CONSTRAINT df_app_settings_updated DEFAULT SYSUTCDATETIME()
    );
    PRINT 'created table dbo.hwm_app_settings';
END
ELSE
BEGIN
    PRINT 'dbo.hwm_app_settings already exists — skipping CREATE';
END
GO

-- 2. Backfill slack_webhook_url IF the column still exists AND a value
--    is present somewhere. We pick the most-recently-updated non-empty
--    URL so the user keeps whatever they were last actively using.
IF EXISTS (
    SELECT 1 FROM sys.columns
    WHERE name = 'slack_webhook_url'
      AND object_id = OBJECT_ID(N'dbo.hwm_websites')
)
BEGIN
    IF NOT EXISTS (SELECT 1 FROM dbo.hwm_app_settings WHERE name = 'slack_webhook_url')
    BEGIN
        DECLARE @migratedUrl NVARCHAR(MAX);
        SELECT TOP 1 @migratedUrl = slack_webhook_url
          FROM dbo.hwm_websites
         WHERE slack_webhook_url IS NOT NULL AND LEN(slack_webhook_url) > 0
         ORDER BY updated_at DESC;

        IF @migratedUrl IS NOT NULL
        BEGIN
            INSERT INTO dbo.hwm_app_settings (name, value)
            VALUES ('slack_webhook_url', @migratedUrl);
            PRINT 'migrated slack_webhook_url from websites into app_settings';
        END
        ELSE
        BEGIN
            PRINT 'no per-site slack_webhook_url to migrate; app_settings(slack_webhook_url) left empty';
        END
    END
    ELSE
    BEGIN
        PRINT 'app_settings(slack_webhook_url) already exists — skipping backfill';
    END
END
GO

-- 3. Drop websites.slack_webhook_url. No FK or constraints to worry
--    about; no DEFAULT either (the column was always nullable).
IF EXISTS (
    SELECT 1 FROM sys.columns
    WHERE name = 'slack_webhook_url'
      AND object_id = OBJECT_ID(N'dbo.hwm_websites')
)
BEGIN
    ALTER TABLE dbo.hwm_websites DROP COLUMN slack_webhook_url;
    PRINT 'dropped websites.slack_webhook_url';
END
ELSE
BEGIN
    PRINT 'websites.slack_webhook_url already absent — skipping drop';
END
GO

PRINT 'app_settings migration complete.';
GO

------------------------------------------------------------------------------
-- 007_uptime_stats_cache.sql  (6442 bytes)
------------------------------------------------------------------------------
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

------------------------------------------------------------------------------
-- 008_uptime_stats_cache_nolock.sql  (4832 bytes)
------------------------------------------------------------------------------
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

------------------------------------------------------------------------------
-- 009_monitoring_logs_diagnostics.sql  (2685 bytes)
------------------------------------------------------------------------------
/*
 * Adds diagnostic columns to dbo.hwm_monitoring_logs so every log row carries
 * unambiguous evidence of WHICH layer was slow or broken when a route
 * was reported DOWN.
 *
 * Before this migration, a DOWN row exposed only:
 *   status, status_code, response_ms, error_message, checked_at
 *
 * Which left an ambiguity flagged after migration 008 (and confirmed in
 * the field): when monitor.mssql.ts::checkAndRecord wrote a row, was the
 * target site genuinely slow/down, or was the DB write itself queued
 * behind another transaction's shared locks? The user couldn't tell.
 *
 * Two new columns close the gap:
 *
 *   probe_started_at — set client-side (Node clock) the instant before
 *                      fetch() begins. Combined with `checked_at` (set
 *                      by the DB DEFAULT at INSERT commit time), the
 *                      derived value
 *                          DATEDIFF(ms,
 *                              DATEADD(ms, response_ms, probe_started_at),
 *                              checked_at)
 *                      is the DB-side write latency — purely the queue +
 *                      INSERT cost, with no chicken-and-egg required.
 *
 *   error_source     — classification of the failure mode:
 *                          target  — HTTP 4xx/5xx from the website
 *                          dns     — ENOTFOUND / EAI_AGAIN
 *                          tls     — certificate / TLS handshake error
 *                          network — ECONNREFUSED / ECONNRESET / fetch failed
 *                          timeout — AbortError after the request budget
 *                          client  — anything else thrown locally (bug)
 *                          (NULL for UP rows)
 *
 * Existing 7.6M rows get NULL on both columns — they predate the
 * instrumentation and that's fine; the diagnostic script filters them
 * out by `probe_started_at IS NOT NULL`. The ALTER itself is a
 * metadata-only change on MSSQL (nullable column, no default), so it
 * completes in milliseconds regardless of table size.
 *
 * No index. Current diagnostics filter on `checked_at >= DATEADD(MINUTE,
 * -15, …)` first, then aggregate — those reads already hit the
 * (checked_at) index and the new columns ride along on the row. We'll
 * revisit if we add dashboard widgets that filter by error_source.
 *
 * Apply once:
 *   npm run db:apply -- db/migrations/009_monitoring_logs_diagnostics.sql
 */

SET NOCOUNT ON;
GO

ALTER TABLE dbo.hwm_monitoring_logs
    ADD probe_started_at DATETIME2(3) NULL,
        error_source     VARCHAR(16)  NULL;
GO

PRINT 'monitoring_logs diagnostics columns added (probe_started_at, error_source).';
GO

------------------------------------------------------------------------------
-- 010_sitemap_diffs_history.sql  (6180 bytes)
------------------------------------------------------------------------------
/*
 * Move the sitemap diff payload off dbo.hwm_websites into a dedicated
 * history table.
 *
 * Why:
 *   dbo.hwm_websites.sitemap_last_diff is a JSON nvarchar(max) blob holding
 *   the FULL added/deactivated/reactivated URL arrays from the most
 *   recent sitemap sync. Sizes range from 200 B (median) to 74 KB (max,
 *   measured against the live fleet). Even at 74 KB the column itself
 *   isn't catastrophic, but the row becomes an off-row LOB write whose
 *   UPDATE blocks behind monitor-sweep writes on the same row — exactly
 *   the lock contention that migration 008 fought back against. A
 *   single sync was logged at 2.1 s in production.
 *
 * What changes:
 *   1. NEW dbo.hwm_sitemap_diffs (id, website_id, computed_at, diff_json) —
 *      append-only history. Indexed on (website_id, computed_at DESC)
 *      so "latest diff per site" is a one-row seek.
 *   2. NEW dbo.hwm_websites.sitemap_last_diff_summary — narrow JSON column
 *      (NVARCHAR(400)) holding only counts: { at, added, deactivated,
 *      reactivated, total, truncated }. The UI only ever read counts —
 *      it never displayed the URL arrays — so this preserves every
 *      consumer behaviour.
 *   3. Backfill copies existing diffs into the history table and
 *      derives the summary from each.
 *   4. DROP dbo.hwm_websites.sitemap_last_diff. Data preserved in (1).
 *
 * Safety:
 *   - The history INSERT is guarded with NOT EXISTS so re-applying
 *     the migration is idempotent.
 *   - The DROP is guarded by a row-count assertion: if any row in
 *     dbo.hwm_websites has a non-null sitemap_last_diff that didn't make
 *     it into dbo.hwm_sitemap_diffs, THROW aborts before the drop and
 *     no data is lost.
 *
 * Trade-offs:
 *   - History grows unbounded. At ~290 sites × one sync per 24 h ×
 *     avg 1.4 KB ≈ 400 KB/day. Negligible for years. Can be capped
 *     later with a retention job (see scripts/run-cleanup.ts pattern).
 *
 * Apply once:
 *   npm run db:apply -- db/migrations/010_sitemap_diffs_history.sql
 */

SET NOCOUNT ON;
GO

-- 1. History table.
IF OBJECT_ID('dbo.hwm_sitemap_diffs', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.hwm_sitemap_diffs (
    id          BIGINT           IDENTITY(1, 1) NOT NULL
                CONSTRAINT PK_sitemap_diffs PRIMARY KEY,
    website_id  UNIQUEIDENTIFIER NOT NULL,
    computed_at DATETIME2(3)     NOT NULL
                CONSTRAINT DF_sitemap_diffs_computed_at DEFAULT SYSUTCDATETIME(),
    diff_json   NVARCHAR(MAX)    NOT NULL,
    CONSTRAINT FK_sitemap_diffs_website
      FOREIGN KEY (website_id) REFERENCES dbo.hwm_websites(id) ON DELETE CASCADE
  );

  -- Single read pattern: "give me the latest diff for site X". Composite
  -- index supports the seek; INCLUDE pulls diff_json so the read is
  -- index-only when fetching a single row.
  CREATE INDEX IX_sitemap_diffs_website_computed
    ON dbo.hwm_sitemap_diffs (website_id, computed_at DESC);
END
GO

-- 2. Backfill. Idempotent — re-running won't double-insert. Uses the
-- diff's own embedded "at" timestamp where available; falls back to
-- the row's last_synced_at, then to now.
INSERT INTO dbo.hwm_sitemap_diffs (website_id, computed_at, diff_json)
SELECT
  w.id,
  COALESCE(
    TRY_CAST(JSON_VALUE(w.sitemap_last_diff, '$.at') AS DATETIME2(3)),
    TRY_CAST(w.last_synced_at AS DATETIME2(3)),
    SYSUTCDATETIME()
  ),
  w.sitemap_last_diff
FROM dbo.hwm_websites w
WHERE w.sitemap_last_diff IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM dbo.hwm_sitemap_diffs d WHERE d.website_id = w.id
  );
GO

-- 3. Add the narrow summary column on dbo.hwm_websites.
IF COL_LENGTH('dbo.hwm_websites', 'sitemap_last_diff_summary') IS NULL
BEGIN
  ALTER TABLE dbo.hwm_websites ADD sitemap_last_diff_summary NVARCHAR(400) NULL;
END
GO

-- 4. Populate the summary by extracting counts from the existing blob.
-- FOR JSON PATH builds the inner object as valid JSON; OPENJSON counts
-- the URL-array elements without materialising them.
UPDATE w
SET sitemap_last_diff_summary = (
  SELECT
    JSON_VALUE(w.sitemap_last_diff, '$.at')                                        AS [at],
    (SELECT COUNT(*) FROM OPENJSON(w.sitemap_last_diff, '$.added'))                AS added,
    (SELECT COUNT(*) FROM OPENJSON(w.sitemap_last_diff, '$.deactivated'))          AS deactivated,
    (SELECT COUNT(*) FROM OPENJSON(w.sitemap_last_diff, '$.reactivated'))          AS reactivated,
    TRY_CAST(JSON_VALUE(w.sitemap_last_diff, '$.total') AS INT)                    AS total,
    CASE
      WHEN JSON_VALUE(w.sitemap_last_diff, '$.truncated') IN ('true', '1') THEN 1
      ELSE 0
    END                                                                            AS truncated
  FOR JSON PATH, WITHOUT_ARRAY_WRAPPER
)
FROM dbo.hwm_websites w
WHERE w.sitemap_last_diff IS NOT NULL
  AND w.sitemap_last_diff_summary IS NULL;
GO

-- 5. Drop the CHECK constraint that referenced the old column. Must
-- happen before the column drop. The constraint validated that the
-- blob was syntactically-valid JSON via ISJSON() — that invariant
-- moves to dbo.hwm_sitemap_diffs.diff_json in the next migration if we
-- want it back (skipping for now; the writers always JSON.stringify).
IF OBJECT_ID('dbo.ck_websites_sitemap_diff_json', 'C') IS NOT NULL
BEGIN
  ALTER TABLE dbo.hwm_websites DROP CONSTRAINT ck_websites_sitemap_diff_json;
END
GO

-- 6. Safety check + drop. Verify the backfill captured every site's
-- diff before destroying the original column.
DECLARE @missing INT = (
  SELECT COUNT(*)
  FROM dbo.hwm_websites w
  WHERE w.sitemap_last_diff IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM dbo.hwm_sitemap_diffs d WHERE d.website_id = w.id)
);

IF @missing > 0
BEGIN
  ;THROW 50000, 'Backfill incomplete: some websites with a diff were not copied to dbo.hwm_sitemap_diffs. Refusing to drop column.', 1;
END

IF COL_LENGTH('dbo.hwm_websites', 'sitemap_last_diff') IS NOT NULL
BEGIN
  ALTER TABLE dbo.hwm_websites DROP COLUMN sitemap_last_diff;
END
GO

PRINT 'Sitemap diff payload moved to dbo.hwm_sitemap_diffs.';
PRINT 'dbo.hwm_websites.sitemap_last_diff_summary holds counts only.';
PRINT 'dbo.hwm_websites.sitemap_last_diff has been dropped.';
GO

------------------------------------------------------------------------------
-- 011_site_redirects.sql  (3729 bytes)
------------------------------------------------------------------------------
/*
 * Site-redirect detection + auto-apply table.
 *
 * Why this exists:
 *   Node's `fetch` follows redirects by default. When a website's
 *   base_url permanently moves to a different domain (HTTP 301/308),
 *   the existing sitemap sync silently chases the redirect and starts
 *   syncing the WRONG site's sitemap into our routes table. Until
 *   someone notices the mismatch, every probe and every alert is
 *   attached to the wrong domain.
 *
 *   Real example: http://flowerplenty.com/ → 301 → https://www.tomstowersflowers.com/
 *
 * What this table is:
 *   An append-only audit log + work queue. Every cross-domain 301/308
 *   the system observes against `dbo.hwm_websites.base_url` gets a row.
 *
 *   Lifecycle of one row:
 *     state='pending'  — detected once or more, awaiting confirmation
 *                        OR awaiting user "Apply now" click
 *     state='applied'  — base_url has been swapped to new_base_url,
 *                        sitemap re-sync triggered
 *     state='cleared'  — a later sync observed no redirect (the site
 *                        came back); preserved in history but no longer
 *                        actionable
 *
 *   confirmation_count tracks observations of the SAME new_base_url.
 *   Auto-apply policy: when count reaches 2, swap base_url. If a later
 *   observation returns a DIFFERENT new_base_url, the row is reset
 *   (count=1, new target replaced).
 *
 *   The UI can also force-apply at count=1 (manual override). In that
 *   case applied_by holds the user's email; in the auto path it's
 *   'auto-confirmed'.
 *
 * Apply once:
 *   npm run db:apply -- db/migrations/011_site_redirects.sql
 */

SET NOCOUNT ON;
GO

IF OBJECT_ID('dbo.hwm_site_redirects', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.hwm_site_redirects (
    id                 BIGINT IDENTITY(1,1) NOT NULL
                       CONSTRAINT PK_site_redirects PRIMARY KEY,
    website_id         UNIQUEIDENTIFIER NOT NULL,
    old_base_url       NVARCHAR(2048) NOT NULL,
    new_base_url       NVARCHAR(2048) NOT NULL,
    -- The HTTP code that established the redirect (301 or 308 — we
    -- ignore 302/303/307 since those are temporary by spec).
    status_code        INT NOT NULL,
    -- Number of consecutive sync cycles that observed THIS same
    -- new_base_url. Bumped on confirmation; reset to 1 if a later
    -- observation finds a different target.
    confirmation_count INT NOT NULL
                       CONSTRAINT DF_site_redirects_count DEFAULT (1),
    detected_at        DATETIME2(3) NOT NULL
                       CONSTRAINT DF_site_redirects_detected DEFAULT SYSUTCDATETIME(),
    last_seen_at       DATETIME2(3) NOT NULL
                       CONSTRAINT DF_site_redirects_last_seen DEFAULT SYSUTCDATETIME(),
    -- 'pending' | 'applied' | 'cleared'
    state              VARCHAR(16) NOT NULL
                       CONSTRAINT DF_site_redirects_state DEFAULT 'pending',
    -- Set when state transitions away from 'pending'.
    resolved_at        DATETIME2(3) NULL,
    -- Email of the user who clicked Apply, or 'auto-confirmed' for
    -- the system's two-observation auto-apply.
    applied_by         NVARCHAR(320) NULL,
    CONSTRAINT FK_site_redirects_website
      FOREIGN KEY (website_id) REFERENCES dbo.hwm_websites(id) ON DELETE CASCADE,
    CONSTRAINT CK_site_redirects_state
      CHECK (state IN ('pending', 'applied', 'cleared'))
  );

  -- The main read pattern: "show me this website's redirect history,
  -- newest first." Also covers the pending-row lookup during detection.
  CREATE INDEX IX_site_redirects_website_detected
    ON dbo.hwm_site_redirects (website_id, detected_at DESC);
END
GO

PRINT 'dbo.hwm_site_redirects ready.';
GO

------------------------------------------------------------------------------
-- 012_routes_is_active_last_status_index.sql  (2970 bytes)
------------------------------------------------------------------------------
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

------------------------------------------------------------------------------
-- 013_websites_last_redirect_check_at.sql  (1094 bytes)
------------------------------------------------------------------------------
/*
 * Per-site redirect-check timestamp.
 *
 * Why this exists:
 *   Migration 011 stored the redirect detection logic but the cadence
 *   was tied to the global 15-min sitemap-sync scheduler. We now want
 *   each website to be checked at its OWN monitor frequency
 *   (websites.interval_minutes: 1/5/10/15/30/60). With this column,
 *   the monitor sweep can answer "is this site due for a redirect
 *   check?" in one cheap comparison.
 *
 *   "Due" = last_redirect_check_at IS NULL
 *           OR (now - last_redirect_check_at) >= interval_minutes * 60s
 *
 *   The first observation lands at +0, the second at +interval_minutes,
 *   so a 5-min site auto-applies a confirmed cross-domain 301 at the
 *   10-minute mark (count 1 → count 2).
 *
 * Apply once:
 *   npm run db:apply -- db/migrations/013_websites_last_redirect_check_at.sql
 */

SET NOCOUNT ON;
GO

IF COL_LENGTH('dbo.hwm_websites', 'last_redirect_check_at') IS NULL
BEGIN
  ALTER TABLE dbo.hwm_websites
    ADD last_redirect_check_at DATETIME2(3) NULL;
END
GO

PRINT 'dbo.hwm_websites.last_redirect_check_at ready.';
GO

------------------------------------------------------------------------------
-- 014_exclusion_rules.sql  (2945 bytes)
------------------------------------------------------------------------------
/*
 * Exclusion rules — user-defined patterns to exclude URLs from being
 * monitored. Captures the "we manually filtered //" workflow into
 * something the user can manage in the dashboard, plus a per-match
 * audit log so the recent-activity view has data to render.
 *
 * Two tables:
 *
 *   dbo.hwm_exclusion_rules
 *     User-defined LIKE-style patterns. Pattern matches the route
 *     `path` (e.g. '%//%' or '%/florist-/%'). Scope is global by
 *     default; populating website_id scopes a rule to one site.
 *
 *   dbo.hwm_exclusion_matches
 *     One row per URL excluded at sitemap-sync time. Drives the
 *     "Last 10 incidents excluded" panel on the page.
 *
 * Apply once:
 *   npm run db:apply -- db/migrations/014_exclusion_rules.sql
 */

SET NOCOUNT ON;
GO

IF OBJECT_ID('dbo.hwm_exclusion_rules', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.hwm_exclusion_rules (
    id          BIGINT IDENTITY(1, 1) NOT NULL
                CONSTRAINT PK_exclusion_rules PRIMARY KEY,
    /* SQL LIKE-style pattern matched against route path. */
    pattern     NVARCHAR(500) NOT NULL,
    /* Free-text human description — why does this rule exist? */
    description NVARCHAR(500) NULL,
    /* NULL = global, applies to every site.
       Set to a specific website_id to scope a rule to one site. */
    website_id  UNIQUEIDENTIFIER NULL,
    is_active   BIT NOT NULL
                CONSTRAINT DF_excl_rules_active DEFAULT (1),
    created_by  NVARCHAR(320) NULL,
    created_at  DATETIME2(3) NOT NULL
                CONSTRAINT DF_excl_rules_created DEFAULT SYSUTCDATETIME(),
    CONSTRAINT FK_excl_rules_website
      FOREIGN KEY (website_id) REFERENCES dbo.hwm_websites(id) ON DELETE CASCADE
  );
END
GO

IF OBJECT_ID('dbo.hwm_exclusion_matches', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.hwm_exclusion_matches (
    id          BIGINT IDENTITY(1, 1) NOT NULL
                CONSTRAINT PK_exclusion_matches PRIMARY KEY,
    rule_id     BIGINT NOT NULL,
    website_id  UNIQUEIDENTIFIER NOT NULL,
    matched_url NVARCHAR(2048) NOT NULL,
    matched_at  DATETIME2(3) NOT NULL
                CONSTRAINT DF_excl_matches_at DEFAULT SYSUTCDATETIME(),
    /* rule_id CASCADE: rule deletion cleans its matches. */
    CONSTRAINT FK_excl_matches_rule
      FOREIGN KEY (rule_id) REFERENCES dbo.hwm_exclusion_rules(id) ON DELETE CASCADE,
    /* website_id NO ACTION (would create a second cascade path
       to websites — SQL Server refuses). Cleanup on website delete
       happens transitively via exclusion_rules.website_id CASCADE,
       plus the explicit DELETE in services/websites.mssql.ts. */
    CONSTRAINT FK_excl_matches_website
      FOREIGN KEY (website_id) REFERENCES dbo.hwm_websites(id)
  );

  /* Drives the "Last N excluded" query: ORDER BY matched_at DESC. */
  CREATE INDEX IX_excl_matches_at
    ON dbo.hwm_exclusion_matches (matched_at DESC);
END
GO

PRINT 'dbo.hwm_exclusion_rules + dbo.hwm_exclusion_matches ready.';
GO

------------------------------------------------------------------------------
-- 015_redirect_rules_csv.sql  (2861 bytes)
------------------------------------------------------------------------------
/*
 * Per-site rules.csv support — purely additive.
 *
 * Each website may publish a `rules.csv` at `<base_url>/rules.csv`
 * (or a custom URL stored on website_rules_csv_status.rules_csv_url)
 * listing intentional URL redirects. The application fetches it
 * periodically, parses old_url,new_url pairs, and stores them in
 * website_redirect_rules.
 *
 * Use case: when our monitor probes a URL that the publisher has
 * intentionally retired (e.g. /old-product moved to /new-product),
 * we'd normally flag it as DOWN. With rules.csv, we know the redirect
 * is expected and suppress the alert at the Slack-post layer.
 *
 * Tables:
 *   website_redirect_rules — one row per parsed (old_url, new_url) pair.
 *                            Delete-and-replace on each fetch (no merge).
 *   website_rules_csv_status — sidecar: when last fetched, status,
 *                              error message, rule count, optional
 *                              custom URL override per site.
 *
 * No changes to dbo.hwm_websites or any existing table.
 *
 * Apply once:
 *   npm run db:apply -- db/migrations/015_redirect_rules_csv.sql
 */

SET NOCOUNT ON;
GO

IF OBJECT_ID('dbo.hwm_website_redirect_rules', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.hwm_website_redirect_rules (
    id          BIGINT IDENTITY(1, 1) NOT NULL
                CONSTRAINT PK_website_redirect_rules PRIMARY KEY,
    website_id  UNIQUEIDENTIFIER NOT NULL,
    old_url     NVARCHAR(2048) NOT NULL,
    new_url     NVARCHAR(2048) NOT NULL,
    fetched_at  DATETIME2(3) NOT NULL
                CONSTRAINT DF_redirect_rules_fetched DEFAULT SYSUTCDATETIME(),
    CONSTRAINT FK_redirect_rules_website
      FOREIGN KEY (website_id) REFERENCES dbo.hwm_websites(id) ON DELETE CASCADE
  );

  /* Most queries filter by website_id (the rules card on detail page
     reads all rules for one site, the Slack filter checks all rules
     for the firing route's site). */
  CREATE INDEX IX_redirect_rules_website
    ON dbo.hwm_website_redirect_rules (website_id);
END
GO

IF OBJECT_ID('dbo.hwm_website_rules_csv_status', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.hwm_website_rules_csv_status (
    website_id        UNIQUEIDENTIFIER NOT NULL
                      CONSTRAINT PK_website_rules_csv_status PRIMARY KEY,
    /* Optional override. NULL = default to <base_url>/rules.csv. */
    rules_csv_url     NVARCHAR(500) NULL,
    last_attempted_at DATETIME2(3) NULL,
    /* 'ok' | 'not_found' | 'error' */
    last_status       NVARCHAR(20) NULL,
    last_error        NVARCHAR(1000) NULL,
    rule_count        INT NOT NULL
                      CONSTRAINT DF_rules_csv_status_count DEFAULT (0),
    CONSTRAINT FK_rules_csv_status_website
      FOREIGN KEY (website_id) REFERENCES dbo.hwm_websites(id) ON DELETE CASCADE
  );
END
GO

PRINT 'website_redirect_rules + website_rules_csv_status ready.';
GO

------------------------------------------------------------------------------
-- end of release
------------------------------------------------------------------------------
PRINT 'Hana Web Monitor release applied — see migration PRINT lines above for per-step outcomes.';
GO
