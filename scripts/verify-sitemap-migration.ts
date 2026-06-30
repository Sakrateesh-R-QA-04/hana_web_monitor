/**
 * One-shot post-migration sanity check for 010_sitemap_diffs_history.
 *
 * Confirms:
 *   * dbo.sitemap_last_diff no longer exists on dbo.hwm_websites.
 *   * dbo.sitemap_last_diff_summary IS populated on every row that
 *     previously had a diff.
 *   * dbo.hwm_sitemap_diffs has at least as many distinct websites as
 *     dbo.hwm_websites.sitemap_last_diff_summary IS NOT NULL.
 *
 * Run after `npm run db:apply -- db/migrations/010_sitemap_diffs_history.sql`.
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
  const { db } = await import("../db/index.js");

  const col = await sql<{ col_exists: number }>`
    SELECT CASE WHEN COL_LENGTH('dbo.hwm_websites', 'sitemap_last_diff') IS NULL
                THEN 0 ELSE 1 END AS col_exists
  `.execute(db);
  const colExists = Number(col.rows[0]?.col_exists ?? 1) === 1;

  const counts = await sql<{
    history_rows: number;
    history_sites: number;
    summary_populated: number;
  }>`
    SELECT
      (SELECT COUNT(*)          FROM dbo.hwm_sitemap_diffs)              AS history_rows,
      (SELECT COUNT(DISTINCT website_id) FROM dbo.hwm_sitemap_diffs)     AS history_sites,
      (SELECT COUNT(*) FROM dbo.hwm_websites WHERE sitemap_last_diff_summary IS NOT NULL) AS summary_populated
  `.execute(db);
  const c = counts.rows[0];

  const sample = await sql<{
    name: string;
    summary: string | null;
    history_count: number;
  }>`
    SELECT TOP 5
      w.name,
      w.sitemap_last_diff_summary AS summary,
      (SELECT COUNT(*) FROM dbo.hwm_sitemap_diffs d WHERE d.website_id = w.id) AS history_count
    FROM dbo.hwm_websites w
    WHERE w.sitemap_last_diff_summary IS NOT NULL
    ORDER BY w.name
  `.execute(db);

  console.log("\n=== Migration 010 verification ===");
  console.log(`dbo.hwm_websites.sitemap_last_diff dropped?   ${colExists ? "NO ✗" : "yes ✓"}`);
  console.log(`dbo.hwm_sitemap_diffs total rows:             ${c?.history_rows ?? 0}`);
  console.log(`dbo.hwm_sitemap_diffs distinct websites:      ${c?.history_sites ?? 0}`);
  console.log(`dbo.hwm_websites rows with summary populated: ${c?.summary_populated ?? 0}`);

  console.log("\nSample summaries (first 5 sites):");
  for (const r of sample.rows) {
    console.log(`  ${r.name.padEnd(36).slice(0, 36)}  history=${r.history_count}  ${r.summary?.slice(0, 80) ?? "—"}`);
  }

  const ok =
    !colExists &&
    Number(c?.history_sites ?? 0) === Number(c?.summary_populated ?? -1);
  console.log("");
  console.log(ok ? "✓ Migration verified clean." : "✗ Migration state looks off — investigate.");

  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
