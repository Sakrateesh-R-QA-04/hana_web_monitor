/**
 * Find and (optionally) deactivate currently-active routes whose
 * `path` matches the same malformed patterns we now reject at sitemap
 * sync time. Run once to clean up the historical noise:
 *
 *   npx tsx scripts/deactivate-malformed-routes.ts          # dry run
 *   npx tsx scripts/deactivate-malformed-routes.ts --apply  # commit
 *
 * The matching rule mirrors services/sitemap.ts::isMalformedPath:
 *   * double-slash anywhere in the path (e.g. /categories//13673)
 *
 * Earlier draft also had a "segment-ending-in-dash before digits"
 * rule but it false-positived on 2,200+ legitimate publisher slugs
 * whose generators emit trailing dashes (e.g. /flower/x-y-z-/12345).
 * Pulled it; only the unambiguous double-slash check remains.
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

  // Two SQL patterns mirroring the JS regex/string checks.
  // SQL Server LIKE: '%//%' for the double-slash; '%-/[0-9]%' for
  // "<word>-/<digit>...". The bracket class [0-9] matches a single
  // digit, which is enough to require an ID after the dash-slash.
  const rows = await sql<{
    id: string;
    website_name: string;
    base_url: string;
    path: string;
    last_status: string | null;
  }>`
    SELECT r.id, w.name AS website_name, w.base_url, r.path, r.last_status
    FROM dbo.hwm_routes r WITH (READUNCOMMITTED)
    JOIN dbo.hwm_websites w WITH (READUNCOMMITTED) ON w.id = r.website_id
    WHERE r.is_active = 1
      AND r.path LIKE '%//%'
    ORDER BY w.name, r.path
  `.execute(db);

  console.log(`\n=== Active routes matching malformed-path rules ===`);
  console.log(`  ${rows.rows.length} candidate(s).\n`);
  for (const r of rows.rows) {
    console.log(`  ${r.website_name.padEnd(28).slice(0, 28)}  ${r.path}`);
  }

  if (rows.rows.length === 0) {
    console.log("\n  (nothing to clean up)");
  } else if (!apply) {
    console.log(
      "\n(dry-run — re-run with `--apply` to deactivate these routes)"
    );
  } else {
    console.log("\n=== APPLY — setting is_active=0 on matching routes ===");
    const r = await sql`
      UPDATE dbo.hwm_routes
      SET is_active = 0
      WHERE is_active = 1
        AND path LIKE '%//%'
    `.execute(db);
    console.log(`  ✓ Deactivated ${r.numAffectedRows ?? 0n} route(s).`);
  }

  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
