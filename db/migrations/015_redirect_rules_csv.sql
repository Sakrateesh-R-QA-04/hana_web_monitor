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
