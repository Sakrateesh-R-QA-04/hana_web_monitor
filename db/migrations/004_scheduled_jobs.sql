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
