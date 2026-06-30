/**
 * Inspect (and optionally clean) orphan rows for deleted websites.
 *
 *   1. Report ON DELETE policy of every FK to dbo.hwm_websites.id.
 *   2. Count orphan rows per dependent table (`website_id` not in
 *      dbo.hwm_websites).
 *   3. Show the top vanished site_ids by orphan log count.
 *   4. With `--apply`, DELETE those orphan rows inside a transaction.
 *
 * Pure read by default. The `--apply` flag is the only way to
 * mutate data — every other invocation is a dry run.
 *
 * Usage:
 *   npx tsx scripts/diagnose-orphan-logs.ts          # dry run
 *   npx tsx scripts/diagnose-orphan-logs.ts --apply  # delete orphans
 */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { sql } from "kysely";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

async function main() {
  const apply = process.argv.includes("--apply");
  const { db } = await import("../db/index.js");

  console.log("\n=== Foreign keys referencing dbo.hwm_websites.id ===");
  const fks = await sql<{
    fk_name: string;
    parent_table: string;
    parent_column: string;
    delete_action: string;
  }>`
    SELECT
      fk.name              AS fk_name,
      OBJECT_NAME(fk.parent_object_id) AS parent_table,
      c.name               AS parent_column,
      fk.delete_referential_action_desc AS delete_action
    FROM sys.foreign_keys fk
    JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
    JOIN sys.columns c ON c.object_id = fkc.parent_object_id
                      AND c.column_id = fkc.parent_column_id
    WHERE fk.referenced_object_id = OBJECT_ID('dbo.hwm_websites')
    ORDER BY parent_table, parent_column
  `.execute(db);
  if (fks.rows.length === 0) {
    console.log("  (no FKs to dbo.hwm_websites — every dependent table is unprotected)");
  } else {
    for (const r of fks.rows) {
      console.log(
        `  ${r.parent_table}.${r.parent_column}  →  ${r.fk_name}  ON DELETE ${r.delete_action}`
      );
    }
  }

  // Tables we expect to carry website_id (directly or via route_id).
  const directWebsiteTables = [
    "routes",
    "monitoring_logs",
    "sitemap_diffs",
    "site_redirects",
    "seo_audits",
    "seo_issues",
    "compat_builds",
  ];

  console.log("\n=== Orphans by table (rows whose website_id is not in dbo.hwm_websites) ===");
  for (const t of directWebsiteTables) {
    const r = await sql<{ orphans: number; distinct_sites: number }>`
      SELECT
        COUNT(*) AS orphans,
        COUNT(DISTINCT website_id) AS distinct_sites
      FROM dbo.${sql.raw(t)} t WITH (READUNCOMMITTED)
      WHERE NOT EXISTS (
        SELECT 1 FROM dbo.hwm_websites w WITH (READUNCOMMITTED) WHERE w.id = t.website_id
      )
    `.execute(db);
    const row = r.rows[0];
    const orphans = Number(row?.orphans ?? 0);
    const sites = Number(row?.distinct_sites ?? 0);
    const mark = orphans > 0 ? "⚠" : "✓";
    console.log(
      `  ${mark} ${t.padEnd(20)} ${String(orphans).padStart(8)} orphan rows  ·  ${sites} distinct vanished site(s)`
    );
  }

  // alerts.route_id → routes.id (indirect; a deleted website's routes
  // would orphan the alerts unless the routes FK cascaded). Check whether
  // any alerts point to vanished routes.
  console.log("\n=== Indirect orphans: alerts whose route_id no longer exists ===");
  const alertOrphans = await sql<{ orphans: number }>`
    SELECT COUNT(*) AS orphans
    FROM dbo.hwm_alerts a WITH (READUNCOMMITTED)
    WHERE NOT EXISTS (
      SELECT 1 FROM dbo.hwm_routes r WITH (READUNCOMMITTED) WHERE r.id = a.route_id
    )
  `.execute(db);
  const n = Number(alertOrphans.rows[0]?.orphans ?? 0);
  console.log(`  ${n > 0 ? "⚠" : "✓"} alerts                ${String(n).padStart(8)} orphan rows`);

  // Top vanished site_ids — what would we be cleaning up?
  console.log("\n=== Top 10 vanished website_ids by orphan log count ===");
  const top = await sql<{
    website_id: string;
    log_count: number;
  }>`
    SELECT TOP 10
      ml.website_id,
      COUNT(*) AS log_count
    FROM dbo.hwm_monitoring_logs ml WITH (READUNCOMMITTED)
    WHERE NOT EXISTS (
      SELECT 1 FROM dbo.hwm_websites w WITH (READUNCOMMITTED) WHERE w.id = ml.website_id
    )
    GROUP BY ml.website_id
    ORDER BY COUNT(*) DESC
  `.execute(db);
  if (top.rows.length === 0) {
    console.log("  (no orphan monitoring_logs)");
  } else {
    for (const r of top.rows) {
      console.log(`  ${r.website_id}  ${r.log_count} logs`);
    }
  }

  // ── Optional cleanup ────────────────────────────────────────────────
  if (apply) {
    console.log("\n=== APPLY mode — deleting orphan rows (single transaction) ===");
    await db.transaction().execute(async (trx) => {
      for (const t of directWebsiteTables) {
        const r = await sql`
          DELETE FROM dbo.${sql.raw(t)}
          WHERE NOT EXISTS (
            SELECT 1 FROM dbo.hwm_websites w WHERE w.id = dbo.${sql.raw(t)}.website_id
          )
        `.execute(trx);
        console.log(`  ${t.padEnd(20)} deleted ${(r.numAffectedRows ?? 0n)} orphan row(s)`);
      }
      // Indirect orphans on alerts (route_id no longer exists).
      const aRes = await sql`
        DELETE FROM dbo.hwm_alerts
        WHERE NOT EXISTS (
          SELECT 1 FROM dbo.hwm_routes r WHERE r.id = dbo.hwm_alerts.route_id
        )
      `.execute(trx);
      console.log(`  ${"alerts".padEnd(20)} deleted ${(aRes.numAffectedRows ?? 0n)} orphan row(s)`);
    });
    console.log("\n  ✓ Cleanup committed.");
  } else {
    console.log(
      "\n(dry-run — re-run with `--apply` to delete the orphan rows shown above)"
    );
  }

  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
