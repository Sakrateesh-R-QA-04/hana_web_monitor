/**
 * One-shot verification after migration 012 — confirm the new covering
 * index exists on dbo.hwm_routes, report its size, and time the original
 * slow query against it.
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
  const { db } = await import("../db/index.js");

  // 1. Existence + shape.
  const idx = await sql<{
    name: string;
    type_desc: string;
    is_unique: boolean;
    key_columns: string;
    included_columns: string;
  }>`
    SELECT
      i.name,
      i.type_desc,
      i.is_unique,
      STUFF((
        SELECT ', ' + c.name + (CASE WHEN ic.is_descending_key=1 THEN ' DESC' ELSE '' END)
        FROM sys.index_columns ic
        JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
        WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0
        ORDER BY ic.key_ordinal
        FOR XML PATH('')
      ), 1, 2, '')                                                          AS key_columns,
      ISNULL(STUFF((
        SELECT ', ' + c.name
        FROM sys.index_columns ic
        JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
        WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 1
        FOR XML PATH('')
      ), 1, 2, ''), '(none)')                                               AS included_columns
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('dbo.hwm_routes')
      AND i.name = 'idx_routes_is_active_last_status'
  `.execute(db);

  if (idx.rows.length === 0) {
    console.log("✗ Index NOT found. Did migration 012 apply?");
    await db.destroy();
    process.exit(1);
  }
  const r = idx.rows[0];
  console.log("\n=== Index ===");
  console.log(`  name             : ${r.name}`);
  console.log(`  type             : ${r.type_desc}`);
  console.log(`  unique           : ${r.is_unique}`);
  console.log(`  key columns      : ${r.key_columns}`);
  console.log(`  included columns : ${r.included_columns}`);

  // 2. Size.
  const size = await sql<{ pages: number; mb: number; rows: number }>`
    SELECT
      SUM(ps.used_page_count)                              AS pages,
      CAST(SUM(ps.used_page_count) * 8.0 / 1024 AS DECIMAL(10,2)) AS mb,
      SUM(ps.row_count)                                    AS rows
    FROM sys.dm_db_partition_stats ps
    JOIN sys.indexes i
      ON i.object_id = ps.object_id AND i.index_id = ps.index_id
    WHERE i.object_id = OBJECT_ID('dbo.hwm_routes')
      AND i.name = 'idx_routes_is_active_last_status'
  `.execute(db);
  const s = size.rows[0];
  console.log(`  size             : ${s?.mb ?? 0} MB (${s?.pages ?? 0} pages, ${s?.rows ?? 0} rows)`);

  // 3. Benchmark the previously-slow query. Run it three times — cold
  // first read may still hit disk; runs 2 & 3 should be cached.
  console.log("\n=== Benchmark: select * from routes where is_active AND last_status='DOWN' ===");
  for (let i = 1; i <= 3; i++) {
    const t0 = Date.now();
    const rows = await db
      .selectFrom("hwm_routes")
      .selectAll()
      .where("is_active", "=", true)
      .where("last_status", "=", "DOWN")
      .execute();
    const elapsed = Date.now() - t0;
    console.log(`  run ${i}: ${rows.length} rows in ${elapsed}ms`);
  }

  console.log("\n=== Benchmark: select * from routes where is_active AND last_status='UP' (much wider) ===");
  for (let i = 1; i <= 3; i++) {
    const t0 = Date.now();
    const rows = await db
      .selectFrom("hwm_routes")
      .selectAll()
      .where("is_active", "=", true)
      .where("last_status", "=", "UP")
      .execute();
    const elapsed = Date.now() - t0;
    console.log(`  run ${i}: ${rows.length} rows in ${elapsed}ms`);
  }

  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
