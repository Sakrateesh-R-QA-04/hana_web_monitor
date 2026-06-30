/**
 * One-shot: look up a website by name or base_url fragment, dump its
 * full row, and count its dependent data so we can understand what a
 * delete would touch.
 *
 * Usage: npx tsx scripts/trace-website.ts "thefreshflowermarket"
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
    console.error('Usage: tsx scripts/trace-website.ts "<fragment>"');
    process.exit(1);
  }

  const { db } = await import("../db/index.js");

  console.log(`\n=== Websites matching '%${q}%' (name or base_url, case-insensitive) ===`);
  const sites = await sql<{
    id: string;
    name: string;
    base_url: string;
    is_active: boolean;
    interval_minutes: number;
    created_at: string;
    last_synced_at: string | null;
  }>`
    SELECT id, name, base_url, is_active, interval_minutes, created_at, last_synced_at
    FROM dbo.hwm_websites WITH (READUNCOMMITTED)
    WHERE LOWER(name) LIKE '%' + LOWER(${q}) + '%'
       OR LOWER(base_url) LIKE '%' + LOWER(${q}) + '%'
    ORDER BY name
  `.execute(db);

  if (sites.rows.length === 0) {
    console.log("  (no matches)");
    await db.destroy();
    return;
  }

  for (const s of sites.rows) {
    console.log(`\n  ${s.name}  (id ${s.id})`);
    console.log(`    base_url:        ${s.base_url}`);
    console.log(`    is_active:       ${s.is_active}`);
    console.log(`    interval_min:    ${s.interval_minutes}`);
    console.log(`    created:         ${s.created_at}`);
    console.log(`    last_synced:     ${s.last_synced_at ?? "(never)"}`);

    const counts = await sql<{
      routes_total: number;
      routes_active: number;
      monitoring_logs: number;
      alerts: number;
      seo_audits: number;
      seo_issues: number;
      sitemap_diffs: number;
      site_redirects: number;
      compat_builds: number;
    }>`
      SELECT
        (SELECT COUNT(*) FROM dbo.hwm_routes WITH (READUNCOMMITTED) WHERE website_id = ${s.id})            AS routes_total,
        (SELECT COUNT(*) FROM dbo.hwm_routes WITH (READUNCOMMITTED) WHERE website_id = ${s.id} AND is_active=1) AS routes_active,
        (SELECT COUNT(*) FROM dbo.hwm_monitoring_logs WITH (READUNCOMMITTED) WHERE website_id = ${s.id})   AS monitoring_logs,
        (SELECT COUNT(*) FROM dbo.hwm_alerts WITH (READUNCOMMITTED)
           WHERE route_id IN (SELECT id FROM dbo.hwm_routes WHERE website_id = ${s.id}))                   AS alerts,
        (SELECT COUNT(*) FROM dbo.hwm_seo_audits WITH (READUNCOMMITTED) WHERE website_id = ${s.id})        AS seo_audits,
        (SELECT COUNT(*) FROM dbo.hwm_seo_issues WITH (READUNCOMMITTED) WHERE website_id = ${s.id})        AS seo_issues,
        (SELECT COUNT(*) FROM dbo.hwm_sitemap_diffs WITH (READUNCOMMITTED) WHERE website_id = ${s.id})     AS sitemap_diffs,
        (SELECT COUNT(*) FROM dbo.hwm_site_redirects WITH (READUNCOMMITTED) WHERE website_id = ${s.id})    AS site_redirects,
        (SELECT COUNT(*) FROM dbo.hwm_compat_builds WITH (READUNCOMMITTED) WHERE website_id = ${s.id})     AS compat_builds
    `.execute(db);
    const c = counts.rows[0];
    if (c) {
      console.log(`    routes:          ${c.routes_active}/${c.routes_total} active`);
      console.log(`    monitoring_logs: ${c.monitoring_logs}`);
      console.log(`    alerts:          ${c.alerts}`);
      console.log(`    seo_audits:      ${c.seo_audits}  ·  seo_issues: ${c.seo_issues}`);
      console.log(`    sitemap_diffs:   ${c.sitemap_diffs}  ·  site_redirects: ${c.site_redirects}`);
      console.log(`    compat_builds:   ${c.compat_builds}`);
    }
  }

  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
