/**
 * Print the current DB name + every user table in it, straight from
 * sys.databases / sys.tables. Source of truth — no app code involved.
 *
 *   npx tsx scripts/show-db-state.ts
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
  const { db, closeDb } = await import("../db/index.js");

  const dbname = await sql<{ name: string }>`SELECT DB_NAME() AS name`.execute(db);
  console.log(`\n=== current database ===`);
  console.log(`  ${dbname.rows[0].name}\n`);

  const tables = await sql<{ name: string; row_count: number }>`
    SELECT t.name,
           SUM(p.rows) AS row_count
    FROM sys.tables t
    JOIN sys.partitions p
      ON p.object_id = t.object_id
     AND p.index_id IN (0, 1)
    WHERE t.is_ms_shipped = 0
    GROUP BY t.name
    ORDER BY t.name
  `.execute(db);

  console.log(`=== user tables in this DB (${tables.rows.length}) ===`);
  for (const t of tables.rows) {
    const pref = t.name.startsWith("hwm_") ? "✓ hwm_  " : "✗ NO     ";
    console.log(`  ${pref}${t.name.padEnd(38)} ${String(t.row_count).padStart(12)} rows`);
  }

  const stillUnprefixed = tables.rows.filter((t) => !t.name.startsWith("hwm_"));
  console.log(
    `\n=== summary ===\n  prefixed: ${tables.rows.length - stillUnprefixed.length}\n  unprefixed: ${stillUnprefixed.length}\n`
  );

  await closeDb();
}
main().catch((e) => { console.error(e); process.exit(1); });
