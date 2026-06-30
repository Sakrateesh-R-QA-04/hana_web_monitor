/**
 * Dump the dbo.hwm_site_redirects history for one website so we can see
 * whether a domain swap is what caused the current name/base_url
 * mismatch.
 *
 * Usage: npx tsx scripts/inspect-redirects-for-site.ts "<site name or url fragment>"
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
  const q = process.argv[2];
  if (!q) {
    console.error('Usage: tsx scripts/inspect-redirects-for-site.ts "<fragment>"');
    process.exit(1);
  }
  const { db } = await import("../db/index.js");

  const rows = await sql<{
    id: number;
    name: string;
    base_url: string;
    old_base_url: string;
    new_base_url: string;
    status_code: number;
    confirmation_count: number;
    state: string;
    detected_at: string;
    resolved_at: string | null;
    applied_by: string | null;
  }>`
    SELECT
      sr.id, w.name, w.base_url,
      sr.old_base_url, sr.new_base_url, sr.status_code,
      sr.confirmation_count, sr.state, sr.detected_at, sr.resolved_at, sr.applied_by
    FROM dbo.hwm_site_redirects sr WITH (READUNCOMMITTED)
    JOIN dbo.hwm_websites w WITH (READUNCOMMITTED) ON w.id = sr.website_id
    WHERE LOWER(w.name) LIKE '%' + LOWER(${q}) + '%'
       OR LOWER(w.base_url) LIKE '%' + LOWER(${q}) + '%'
       OR LOWER(sr.old_base_url) LIKE '%' + LOWER(${q}) + '%'
       OR LOWER(sr.new_base_url) LIKE '%' + LOWER(${q}) + '%'
    ORDER BY sr.detected_at DESC
  `.execute(db);

  if (rows.rows.length === 0) {
    console.log("(no redirect history)");
  } else {
    for (const r of rows.rows) {
      console.log(`\n  redirect #${r.id} — state '${r.state}', applied_by '${r.applied_by ?? "(none)"}'`);
      console.log(`    site name:        ${r.name}`);
      console.log(`    site base_url:    ${r.base_url}  (current value on dbo.hwm_websites)`);
      console.log(`    old_base_url:     ${r.old_base_url}`);
      console.log(`    new_base_url:     ${r.new_base_url}`);
      console.log(`    status_code:      ${r.status_code}  ·  confirmation_count ${r.confirmation_count}`);
      console.log(`    detected_at:      ${r.detected_at}`);
      console.log(`    resolved_at:      ${r.resolved_at ?? "(pending)"}`);
    }
  }
  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
