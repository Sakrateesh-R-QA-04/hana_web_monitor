/*
 * Existing-database rename: bring an already-deployed Hana Web Monitor
 * DB onto the `hwm_` table-prefix convention without dropping data.
 *
 * Apply order: BEFORE migrations 001-015. Filename starts with '000a'
 * so it sorts ahead of '001' alphabetically — the build-release-sql.ts
 * generator and the project's apply-mssql-migration.ts both honour
 * lexicographic order.
 *
 * Behaviour:
 *   - For every old (unprefixed) table that still exists AND whose
 *     hwm_-prefixed counterpart does NOT exist: sp_rename it.
 *   - For every old (unprefixed) index name: sp_rename it.
 *   - For the two stored procedures (run_monitoring_cleanup,
 *     refresh_website_uptime_stats): DROP them. Migrations 003 and
 *     008 will re-create them with the new names (CREATE OR ALTER).
 *
 * Idempotent:
 *   - Fresh database (no old tables yet): every branch becomes a
 *     no-op. Migrations 001-015 proceed normally to create the
 *     prefixed schema from scratch.
 *   - Already-renamed database: every branch is also a no-op (the
 *     IS NULL checks on the old objects all return true).
 *   - Half-migrated state (one or two renamed, the rest pending):
 *     finishes the renames it can do, leaves the rest for human eyes.
 *
 * Apply:
 *   npm run db:apply -- db/migrations/000a_pre_rename_to_hwm.sql
 */

SET NOCOUNT ON;
GO

PRINT '=== 000a — renaming existing dbo.<x> to dbo.hwm_<x> ===';
GO

-- ── Tables ───────────────────────────────────────────────────────────
-- For each, only rename if (a) the old name still exists AND (b) the
-- new name does NOT, so re-running this migration is safe.
DECLARE @tables TABLE (old_name SYSNAME, new_name SYSNAME);
INSERT INTO @tables (old_name, new_name) VALUES
  ('users',                      'hwm_users'),
  ('websites',                   'hwm_websites'),
  ('routes',                     'hwm_routes'),
  ('monitoring_logs',            'hwm_monitoring_logs'),
  ('alerts',                     'hwm_alerts'),
  ('cron_heartbeats',            'hwm_cron_heartbeats'),
  ('scheduled_jobs',             'hwm_scheduled_jobs'),
  ('app_settings',               'hwm_app_settings'),
  ('compat_builds',              'hwm_compat_builds'),
  ('seo_audits',                 'hwm_seo_audits'),
  ('seo_issues',                 'hwm_seo_issues'),
  ('website_uptime_stats_cache', 'hwm_website_uptime_stats_cache'),
  ('sitemap_diffs',              'hwm_sitemap_diffs'),
  ('site_redirects',             'hwm_site_redirects'),
  ('exclusion_rules',            'hwm_exclusion_rules'),
  ('exclusion_matches',          'hwm_exclusion_matches'),
  ('website_redirect_rules',     'hwm_website_redirect_rules'),
  ('website_rules_csv_status',   'hwm_website_rules_csv_status');

DECLARE @old SYSNAME, @new SYSNAME, @sql NVARCHAR(400);
DECLARE table_cur CURSOR LOCAL FAST_FORWARD FOR
  SELECT old_name, new_name FROM @tables;
OPEN table_cur;
FETCH NEXT FROM table_cur INTO @old, @new;
WHILE @@FETCH_STATUS = 0
BEGIN
  IF OBJECT_ID('dbo.' + @old, 'U') IS NOT NULL
     AND OBJECT_ID('dbo.' + @new, 'U') IS NULL
  BEGIN
    SET @sql = 'EXEC sp_rename ''dbo.' + @old + ''', ''' + @new + ''';';
    EXEC sp_executesql @sql;
    PRINT '  renamed dbo.' + @old + ' → dbo.' + @new;
  END
  ELSE IF OBJECT_ID('dbo.' + @new, 'U') IS NOT NULL
  BEGIN
    PRINT '  dbo.' + @new + ' already exists — skipping';
  END
  FETCH NEXT FROM table_cur INTO @old, @new;
END
CLOSE table_cur;
DEALLOCATE table_cur;
GO

-- ── Indexes ──────────────────────────────────────────────────────────
-- sp_rename for indexes uses the 'INDEX' object type and the
-- table-qualified form 'dbo.<table>.<index>'. By the time we run
-- this step, the tables have already been renamed above, so we
-- reference the NEW table name.
-- Each GO starts a fresh batch in SQL Server, so @sql declared in
-- the tables block above isn't visible here. Re-declare.
DECLARE @sql NVARCHAR(400);
DECLARE @indexes TABLE (table_name SYSNAME, old_name SYSNAME, new_name SYSNAME);
INSERT INTO @indexes (table_name, old_name, new_name) VALUES
  ('hwm_alerts',          'idx_alerts_type_created_at',         'hwm_idx_alerts_type_created_at'),
  ('hwm_alerts',          'idx_alerts_pending_slack_notify',    'hwm_idx_alerts_pending_slack_notify'),
  ('hwm_monitoring_logs', 'idx_monitoring_logs_route_checked',  'hwm_idx_monitoring_logs_route_checked'),
  ('hwm_routes',          'idx_routes_website_id_active',       'hwm_idx_routes_website_id_active'),
  ('hwm_routes',          'idx_routes_is_active_last_status',   'hwm_idx_routes_is_active_last_status'),
  ('hwm_compat_builds',   'idx_compat_builds_website_started',  'hwm_idx_compat_builds_website_started'),
  ('hwm_compat_builds',   'idx_compat_builds_queued',           'hwm_idx_compat_builds_queued'),
  ('hwm_seo_audits',      'idx_seo_audits_status_finished',     'hwm_idx_seo_audits_status_finished'),
  ('hwm_seo_audits',      'idx_seo_audits_website_started',     'hwm_idx_seo_audits_website_started'),
  ('hwm_seo_issues',      'idx_seo_issues_audit',               'hwm_idx_seo_issues_audit');

DECLARE @t SYSNAME, @oi SYSNAME, @ni SYSNAME;
DECLARE idx_cur CURSOR LOCAL FAST_FORWARD FOR
  SELECT table_name, old_name, new_name FROM @indexes;
OPEN idx_cur;
FETCH NEXT FROM idx_cur INTO @t, @oi, @ni;
WHILE @@FETCH_STATUS = 0
BEGIN
  IF OBJECT_ID('dbo.' + @t, 'U') IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM sys.indexes
       WHERE name = @oi AND object_id = OBJECT_ID('dbo.' + @t)
     )
     AND NOT EXISTS (
       SELECT 1 FROM sys.indexes
       WHERE name = @ni AND object_id = OBJECT_ID('dbo.' + @t)
     )
  BEGIN
    SET @sql = 'EXEC sp_rename ''dbo.' + @t + '.' + @oi
               + ''', ''' + @ni + ''', ''INDEX'';';
    EXEC sp_executesql @sql;
    PRINT '  renamed ' + @oi + ' → ' + @ni + ' on ' + @t;
  END
  FETCH NEXT FROM idx_cur INTO @t, @oi, @ni;
END
CLOSE idx_cur;
DEALLOCATE idx_cur;
GO

-- ── Stored procedures ────────────────────────────────────────────────
-- sp_rename on procs is fine, but CREATE OR ALTER PROCEDURE in 003
-- and 008 will recreate the prefixed names cleanly. Simpler to just
-- DROP the old names here and let migrations 003/008 re-create.
IF OBJECT_ID('dbo.run_monitoring_cleanup', 'P') IS NOT NULL
BEGIN
  DROP PROCEDURE dbo.run_monitoring_cleanup;
  PRINT '  dropped legacy proc dbo.run_monitoring_cleanup (migration 003 will recreate as hwm_run_monitoring_cleanup)';
END
GO

IF OBJECT_ID('dbo.refresh_website_uptime_stats', 'P') IS NOT NULL
BEGIN
  DROP PROCEDURE dbo.refresh_website_uptime_stats;
  PRINT '  dropped legacy proc dbo.refresh_website_uptime_stats (migrations 007/008 will recreate as hwm_refresh_website_uptime_stats)';
END
GO

PRINT '=== 000a pre-rename complete. ===';
GO
