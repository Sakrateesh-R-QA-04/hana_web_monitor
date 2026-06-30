/*
 * Post-migration data seeds — pure SQL.
 *
 * Apply this AFTER db/release/release.sql has completed successfully.
 * Equivalent to the tsx scripts that ship in scripts/ — encoded here
 * so the VM can run them in SSMS / sqlcmd without Node.
 *
 * Currently seeds:
 *   - Default global exclusion rule '%//%' (the previously hardcoded
 *     filter; promoted to a managed rule in migration 014).
 *
 * Idempotent — every block guards on existence first.
 */

SET NOCOUNT ON;
GO

-- ── Default exclusion rule ────────────────────────────────────────────
-- Equivalent to: npx tsx scripts/seed-default-exclusion-rules.ts
IF NOT EXISTS (
  SELECT 1 FROM dbo.hwm_exclusion_rules
  WHERE pattern = '%//%' AND website_id IS NULL
)
BEGIN
  INSERT INTO dbo.hwm_exclusion_rules (pattern, description, website_id, created_by)
  VALUES (
    '%//%',
    'Empty path segment (publisher CMS bug) — e.g. /categories//13673. Previously hardcoded in services/sitemap.ts; promoted to a managed rule.',
    NULL,
    'system (seed)'
  );
  PRINT 'seeded global exclusion rule: %//%';
END
ELSE
BEGIN
  PRINT 'global %//% exclusion rule already present — skipping';
END
GO

PRINT 'post-migration seeds complete.';
GO
