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
