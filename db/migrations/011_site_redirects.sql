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
