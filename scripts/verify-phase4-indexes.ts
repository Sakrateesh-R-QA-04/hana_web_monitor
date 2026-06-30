/**
 * Confirms every index named by 002_indexes_phase4.sql exists in the
 * target database. Run after the migration to verify deployment:
 *
 *   npx tsx scripts/verify-phase4-indexes.ts
 *
 * Exits 0 with a per-index ✓ list when all expected indexes are
 * present; exits 1 with the missing names if any are absent.
 */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { sql } from "kysely";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

const EXPECTED: Array<{ table: string; index: string }> = [
  { table: "alerts", index: "idx_alerts_type_created_at" },
  { table: "alerts", index: "idx_alerts_pending_slack_notify" },
  { table: "monitoring_logs", index: "idx_monitoring_logs_route_checked" },
  { table: "routes", index: "idx_routes_website_id_active" },
  { table: "compat_builds", index: "idx_compat_builds_website_started" },
  { table: "compat_builds", index: "idx_compat_builds_queued" },
  { table: "seo_audits", index: "idx_seo_audits_status_finished" },
  { table: "seo_audits", index: "idx_seo_audits_website_started" },
  { table: "seo_issues", index: "idx_seo_issues_audit" },
];

async function main() {
  const { db } = await import("../db/index.js");

  const rows = await sql<{ name: string; tableName: string }>`
    SELECT i.name AS name, OBJECT_NAME(i.object_id) AS tableName
    FROM sys.indexes i
    WHERE i.name LIKE 'idx_%' AND i.is_hypothetical = 0
  `.execute(db);
  const found = new Set(rows.rows.map((r) => `${r.tableName}.${r.name}`));

  let missing = 0;
  for (const { table, index } of EXPECTED) {
    const key = `${table}.${index}`;
    if (found.has(key)) {
      console.log(`  ✓ ${key}`);
    } else {
      console.log(`  ✗ ${key}  MISSING`);
      missing++;
    }
  }

  await db.destroy();
  if (missing > 0) {
    console.error(`\n${missing} index(es) missing. Run scripts/apply-mssql-migration.ts.`);
    process.exit(1);
  }
  console.log(`\n✓ All ${EXPECTED.length} Phase 4 indexes present.`);
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
