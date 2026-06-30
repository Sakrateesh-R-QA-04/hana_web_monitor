/**
 * Seed dbo.hwm_exclusion_rules with the patterns previously hardcoded in
 * services/sitemap.ts. Idempotent — won't insert duplicates.
 *
 *   npx tsx scripts/seed-default-exclusion-rules.ts
 *
 * Currently seeds:
 *   %//%   Empty path segment (publisher CMS bug).
 *          Catches /categories//13673,
 *                  /funeral-homes-flower-delivery//9852,
 *          and the dozen-ish similar URLs we cleaned up manually.
 */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

interface SeedRule {
  pattern: string;
  description: string;
}

const SEEDS: SeedRule[] = [
  {
    pattern: "%//%",
    description:
      "Empty path segment (publisher CMS bug) — e.g. /categories//13673. Previously hardcoded in services/sitemap.ts; promoted to a managed rule on 2026-06-30.",
  },
];

async function main() {
  const { db } = await import("../db/index.js");
  let inserted = 0;
  let skipped = 0;
  for (const s of SEEDS) {
    const existing = await db
      .selectFrom("hwm_exclusion_rules")
      .select("id")
      .where("pattern", "=", s.pattern)
      .where("website_id", "is", null)
      .executeTakeFirst();
    if (existing) {
      console.log(`  ⟳  '${s.pattern}' already present (rule id ${existing.id}) — skipping`);
      skipped++;
      continue;
    }
    const out = await db
      .insertInto("hwm_exclusion_rules")
      .values({
        pattern: s.pattern,
        description: s.description,
        website_id: null,
        created_by: "system (seed)",
      })
      .output(["inserted.id"])
      .executeTakeFirstOrThrow();
    console.log(`  ✓  inserted '${s.pattern}' as rule id ${out.id}`);
    inserted++;
  }
  console.log(`\n  ${inserted} inserted, ${skipped} skipped.`);
  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
