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
