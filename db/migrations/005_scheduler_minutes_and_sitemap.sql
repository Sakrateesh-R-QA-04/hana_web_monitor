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
