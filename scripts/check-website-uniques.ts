/** Inspect dbo.hwm_websites for uniqueness constraints. */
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
  const r = await sql<{ index_name: string; columns: string; is_unique: number }>`
    SELECT
      i.name AS index_name,
      STUFF((
        SELECT ', ' + c.name
        FROM sys.index_columns ic
        JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
        WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id
        ORDER BY ic.key_ordinal
        FOR XML PATH('')
      ), 1, 2, '') AS columns,
      CAST(i.is_unique AS INT) AS is_unique
    FROM sys.indexes i
    WHERE i.object_id = OBJECT_ID('dbo.hwm_websites') AND i.is_hypothetical = 0
    ORDER BY i.is_unique DESC, i.name
  `.execute(db);
  console.log("Indexes on dbo.hwm_websites:");
  for (const row of r.rows) {
    console.log(`  ${row.is_unique ? "UNIQUE" : "      "}  ${row.index_name.padEnd(40)} (${row.columns})`);
  }
  await db.destroy();
}
main().catch((e) => { console.error(e); process.exit(1); });
