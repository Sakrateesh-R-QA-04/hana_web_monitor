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
