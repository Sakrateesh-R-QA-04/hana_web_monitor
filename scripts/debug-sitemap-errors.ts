/** Show the distribution of sitemap_last_error reasons across all sites. */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

async function main() {
  const { db } = await import("../db/index.js");
  const { sql } = await import("kysely");

  console.log("\n=== sitemap_last_status counts ===");
  const statuses = await sql<{ status: string | null; cnt: number }>`
    SELECT ISNULL(sitemap_last_status, '(null)') AS status, COUNT(*) AS cnt
    FROM dbo.hwm_websites WHERE is_active = 1
    GROUP BY sitemap_last_status
    ORDER BY cnt DESC
  `.execute(db);
  for (const r of statuses.rows) {
    console.log(`  ${String(r.status).padEnd(15)} ${r.cnt}`);
  }

  console.log("\n=== Top 10 distinct sitemap_last_error messages ===");
  const errors = await sql<{ msg: string; cnt: number }>`
    SELECT TOP 10 LEFT(ISNULL(sitemap_last_error, '(null)'), 200) AS msg, COUNT(*) AS cnt
    FROM dbo.hwm_websites
    WHERE is_active = 1 AND sitemap_last_status = 'error'
    GROUP BY LEFT(ISNULL(sitemap_last_error, '(null)'), 200)
    ORDER BY cnt DESC
  `.execute(db);
  for (const r of errors.rows) {
    console.log(`  [${r.cnt}] ${r.msg}`);
  }

  console.log("\n=== 5 example failing sites (with sitemap URLs) ===");
  const samples = await sql<{
    name: string;
    base_url: string;
    sitemap_url: string | null;
    sitemap_last_error: string | null;
  }>`
    SELECT TOP 5 name, base_url, sitemap_url, sitemap_last_error
    FROM dbo.hwm_websites
    WHERE is_active = 1 AND sitemap_last_status = 'error'
    ORDER BY NEWID()
  `.execute(db);
  for (const r of samples.rows) {
    console.log(`  ${r.name}`);
    console.log(`    base_url:    ${r.base_url}`);
    console.log(`    sitemap_url: ${r.sitemap_url ?? "(null)"}`);
    console.log(`    error:       ${r.sitemap_last_error ?? "(null)"}`);
  }

  await db.destroy();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
