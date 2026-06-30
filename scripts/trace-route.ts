/**
 * One-shot: given a path fragment, find which website(s) own a route
 * matching it and dump the surrounding context (sitemap_url, when
 * route was last synced, what the live sitemap.xml currently says
 * about that path). Pure read.
 *
 * Use:
 *   npx tsx scripts/trace-route.ts "/categories//15426"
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
  const path = process.argv[2];
  if (!path) {
    console.error('Usage: tsx scripts/trace-route.ts "/categories//15426"');
    process.exit(1);
  }

  const { db } = await import("../db/index.js");

  // 1. Find the route row(s) by exact match, then by fragment.
  const exact = await sql<{
    route_id: string;
    path: string;
    is_active: boolean;
    last_status: string | null;
    last_checked_at: string | null;
    website_id: string;
    name: string;
    base_url: string;
    sitemap_url: string | null;
    last_synced_at: string | null;
  }>`
    SELECT
      r.id AS route_id, r.path, r.is_active, r.last_status, r.last_checked_at,
      w.id AS website_id, w.name, w.base_url, w.sitemap_url, w.last_synced_at
    FROM dbo.hwm_routes r WITH (READUNCOMMITTED)
    JOIN dbo.hwm_websites w WITH (READUNCOMMITTED) ON w.id = r.website_id
    WHERE r.path = ${path}
  `.execute(db);

  console.log(`\n=== Exact match for path '${path}' ===`);
  if (exact.rows.length === 0) {
    console.log("  (no exact match)");
  } else {
    for (const r of exact.rows) {
      console.log(`  ${r.name}  (${r.base_url})`);
      console.log(`    route_id:     ${r.route_id}`);
      console.log(`    is_active:    ${r.is_active}`);
      console.log(`    last_status:  ${r.last_status ?? "(null)"}`);
      console.log(`    last_checked: ${r.last_checked_at ?? "(never)"}`);
      console.log(`    sitemap_url:  ${r.sitemap_url ?? "(default /sitemap.xml)"}`);
      console.log(`    last_synced:  ${r.last_synced_at ?? "(never)"}`);
    }
  }

  // 2. Substring matches in case it's a variant.
  console.log(`\n=== Substring matches LIKE '%${path}%' (up to 10) ===`);
  const fuzzy = await sql<{
    name: string;
    base_url: string;
    path: string;
  }>`
    SELECT TOP 10 w.name, w.base_url, r.path
    FROM dbo.hwm_routes r WITH (READUNCOMMITTED)
    JOIN dbo.hwm_websites w WITH (READUNCOMMITTED) ON w.id = r.website_id
    WHERE r.path LIKE '%' + ${path} + '%' AND r.path <> ${path}
  `.execute(db);
  if (fuzzy.rows.length === 0) {
    console.log("  (no other variants)");
  } else {
    for (const r of fuzzy.rows) {
      console.log(`  ${r.name.padEnd(36).slice(0, 36)}  ${r.path}`);
    }
  }

  // 3. For the first exact-match site, fetch its live sitemap and grep
  //    for the path — proves whether the URL is currently in the
  //    publisher's sitemap.xml or whether it was orphaned by an old sync.
  if (exact.rows.length > 0) {
    const w = exact.rows[0];
    const sitemapUrl = w.sitemap_url ?? `${w.base_url.replace(/\/+$/, "")}/sitemap.xml`;
    console.log(`\n=== Live sitemap check: ${sitemapUrl} ===`);
    try {
      const res = await fetch(sitemapUrl, {
        headers: { "user-agent": "MonitoringSystemBot/1.0 (+trace)" },
      });
      if (!res.ok) {
        console.log(`  sitemap fetch failed: HTTP ${res.status}`);
      } else {
        const body = await res.text();
        const re = new RegExp(
          `<loc>[^<]*${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^<]*</loc>`,
          "gi"
        );
        const matches = body.match(re) ?? [];
        if (matches.length === 0) {
          console.log(`  Path NOT present in current sitemap.xml.`);
          console.log("  Likely orphan from an earlier sync; sitemap publisher has since fixed it.");
        } else {
          console.log(`  ✓ Found in live sitemap — site is currently publishing this URL:`);
          for (const m of matches.slice(0, 5)) {
            console.log(`    ${m}`);
          }
        }
      }
    } catch (e) {
      console.log(`  sitemap fetch errored: ${e instanceof Error ? e.message : e}`);
    }
  }

  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
