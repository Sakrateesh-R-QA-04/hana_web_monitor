/**
 * One-time backfill: for every site_redirects row in 'applied' state,
 * if the website's `name` still matches the OLD host (URL-style auto-
 * generated name), update it to the new host. Catches the pre-fix
 * state where the redirect-apply transaction updated base_url but
 * not name.
 *
 *   npx tsx scripts/fix-redirect-applied-names.ts         # dry run
 *   npx tsx scripts/fix-redirect-applied-names.ts --apply # commit
 */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { sql } from "kysely";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

function stripWww(host: string): string {
  return host.replace(/^www\./i, "").toLowerCase();
}

async function main() {
  const apply = process.argv.includes("--apply");
  const { db } = await import("../db/index.js");

  const rows = await sql<{
    website_id: string;
    current_name: string;
    current_base_url: string;
    old_base_url: string;
    new_base_url: string;
  }>`
    SELECT
      w.id   AS website_id,
      w.name AS current_name,
      w.base_url AS current_base_url,
      sr.old_base_url,
      sr.new_base_url
    FROM dbo.hwm_site_redirects sr WITH (READUNCOMMITTED)
    JOIN dbo.hwm_websites      w  WITH (READUNCOMMITTED) ON w.id = sr.website_id
    WHERE sr.state = 'applied'
  `.execute(db);

  const plan: Array<{ id: string; from: string; to: string }> = [];
  for (const r of rows.rows) {
    let oldHost: string, newHost: string;
    try {
      oldHost = stripWww(new URL(r.old_base_url).host);
      newHost = stripWww(new URL(r.new_base_url).host);
    } catch {
      continue;
    }
    const nameLower = r.current_name.toLowerCase();
    const looksUrlStyle =
      nameLower === oldHost || stripWww(nameLower) === oldHost;
    if (!looksUrlStyle) continue;
    if (!newHost || newHost === oldHost) continue;
    plan.push({ id: r.website_id, from: r.current_name, to: newHost });
  }

  console.log(`\n=== Rename plan (${plan.length} site${plan.length === 1 ? "" : "s"}) ===`);
  for (const p of plan) {
    console.log(`  ${p.from.padEnd(40).slice(0, 40)}  →  ${p.to}`);
  }

  if (plan.length === 0) {
    console.log("  (nothing to rename)");
  } else if (!apply) {
    console.log("\n(dry-run — re-run with `--apply` to commit)");
  } else {
    console.log("\n=== APPLY ===");
    let updated = 0;
    for (const p of plan) {
      const r = await db
        .updateTable("hwm_websites")
        .set({ name: p.to })
        .where("id", "=", p.id)
        .execute();
      if ((r[0]?.numUpdatedRows ?? 0n) > 0n) updated++;
    }
    console.log(`  ✓ Updated ${updated} site name(s).`);
  }

  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
