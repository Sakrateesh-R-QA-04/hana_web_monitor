/**
 * Inspect the other DB on the same instance (HanaWebMonitor) — list
 * tables + whether it looks like a sibling Hana Web Monitor.
 *
 *   npx tsx scripts/inspect-other-db.ts <db_name>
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
  const targetDb = process.argv[2] ?? "HanaWebMonitor";
  const { db, closeDb } = await import("../db/index.js");

  console.log(`\n=== inspecting [${targetDb}] ===\n`);

  const tables = await sql<{ name: string; row_count: number }>`
    SELECT t.name,
           ISNULL(SUM(p.rows), 0) AS row_count
    FROM ${sql.ref(`${targetDb}.sys.tables`)} t
    LEFT JOIN ${sql.ref(`${targetDb}.sys.partitions`)} p
      ON p.object_id = t.object_id
     AND p.index_id IN (0, 1)
    WHERE t.is_ms_shipped = 0
    GROUP BY t.name
    ORDER BY t.name
  `.execute(db);

  if (tables.rows.length === 0) {
    console.log(`  (no user tables)`);
  } else {
    for (const t of tables.rows) {
      const pref = t.name.startsWith("hwm_") ? "✓ hwm_  " : "✗ NO     ";
      console.log(`  ${pref}${t.name.padEnd(38)} ${String(t.row_count).padStart(12)} rows`);
    }
    const unprefixed = tables.rows.filter((t) => !t.name.startsWith("hwm_"));
    console.log(`\n  prefixed: ${tables.rows.length - unprefixed.length}  unprefixed: ${unprefixed.length}`);
  }

  // Database creation time / size — helps tell if this is the
  // production DB or a leftover staging copy.
  const meta = await sql<{ create_date: Date; size_mb: number }>`
    SELECT d.create_date,
           SUM(mf.size) * 8 / 1024 AS size_mb
    FROM sys.databases d
    JOIN sys.master_files mf ON mf.database_id = d.database_id
    WHERE d.name = ${targetDb}
    GROUP BY d.create_date
  `.execute(db);
  if (meta.rows.length > 0) {
    console.log(`\n  created : ${meta.rows[0].create_date}`);
    console.log(`  size    : ${meta.rows[0].size_mb} MB`);
  }

  await closeDb();
}
main().catch((e) => { console.error(e); process.exit(1); });
