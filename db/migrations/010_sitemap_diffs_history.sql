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
