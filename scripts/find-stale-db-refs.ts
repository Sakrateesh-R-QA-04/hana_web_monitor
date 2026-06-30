import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { sql } from "kysely";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

const OLD_TABLES = [
  "users","websites","routes","monitoring_logs","alerts","cron_heartbeats",
  "scheduled_jobs","app_settings","compat_builds","seo_audits","seo_issues",
  "website_uptime_stats_cache","sitemap_diffs","site_redirects",
  "exclusion_rules","exclusion_matches","website_redirect_rules",
  "website_rules_csv_status",
];

async function main() {
  const { db } = await import("../db/index.js");
  console.log(
    `\n=== DB objects (procs / views / functions) whose body still references an unprefixed table ===\n`
  );
  const rows = await sql<{
    object_name: string;
    object_type: string;
    matched_tables: string;
    body_excerpt: string;
  }>`
    SELECT
      OBJECT_SCHEMA_NAME(m.object_id) + '.' + OBJECT_NAME(m.object_id) AS object_name,
      o.type_desc AS object_type,
      STUFF((
        SELECT ',' + t
        FROM (VALUES
          ${sql.join(
            OLD_TABLES.map(
              (t) =>
                sql`(CASE WHEN m.definition LIKE '%dbo.' + ${t} + '%' AND m.definition NOT LIKE '%dbo.hwm_' + ${t} + '%' THEN ${t} ELSE NULL END)`
            )
          )}
        ) v(t)
        WHERE t IS NOT NULL
        FOR XML PATH('')
      ), 1, 1, '') AS matched_tables,
      LEFT(REPLACE(REPLACE(m.definition, CHAR(13), ' '), CHAR(10), ' '), 200) AS body_excerpt
    FROM sys.sql_modules m
    JOIN sys.objects o ON o.object_id = m.object_id
    WHERE o.type IN ('P','V','FN','IF','TF','TR')
  `.execute(db);
  const offenders = rows.rows.filter((r) => r.matched_tables);
  if (offenders.length === 0) {
    console.log("  ✓ Nothing references the old unprefixed names.\n");
  } else {
    for (const r of offenders) {
      console.log(`  ${r.object_type.padEnd(10)} ${r.object_name}`);
      console.log(`    references: ${r.matched_tables}`);
      console.log(`    excerpt:    ${r.body_excerpt.slice(0, 160)}…`);
    }
  }
  await db.destroy();
}
main().catch((e) => { console.error(e); process.exit(1); });
