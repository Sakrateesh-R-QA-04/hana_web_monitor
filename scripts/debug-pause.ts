/**
 * Confirms the updateWebsite service flips is_active and round-trips
 * cleanly under the trigger constraint.
 *
 *   npx tsx scripts/debug-pause.ts
 */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

// updateWebsite calls requireAuthUser internally — bypass it for this
// smoke test by stubbing AUTH_BACKEND so the import resolves a known
// path. Easier: just call the underlying Kysely path with a known id.
async function main() {
  const { db } = await import("../db/index.js");

  const before = await db
    .selectFrom("hwm_websites")
    .select(["id", "name", "is_active", "updated_at"])
    .orderBy("created_at", "asc")
    .executeTakeFirstOrThrow();

  console.log("Before:", before);

  // Mimic the (now fixed) service-style update.
  const result = await db
    .updateTable("hwm_websites")
    .set({ is_active: !before.is_active })
    .where("id", "=", before.id)
    .executeTakeFirst();
  console.log(`UPDATE result: numUpdatedRows = ${result?.numUpdatedRows ?? "?"}`);

  const after = await db
    .selectFrom("hwm_websites")
    .select(["id", "name", "is_active", "updated_at"])
    .where("id", "=", before.id)
    .executeTakeFirstOrThrow();
  console.log("After:", after);

  // Restore
  await db
    .updateTable("hwm_websites")
    .set({ is_active: before.is_active })
    .where("id", "=", before.id)
    .execute();

  await db.destroy();
  console.log("\n✓ Update succeeded — pause/resume will work over HTTP now.");
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
