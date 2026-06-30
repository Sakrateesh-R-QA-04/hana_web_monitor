/** List every trigger in the dbo schema. */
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
  const r = await sql<{
    table_name: string;
    trigger_name: string;
    is_disabled: number;
  }>`
    SELECT
      OBJECT_NAME(parent_id) AS table_name,
      name AS trigger_name,
      is_disabled
    FROM sys.triggers
    WHERE parent_class = 1
    ORDER BY table_name, name
  `.execute(db);

  if (r.rows.length === 0) {
    console.log("No triggers found.");
  } else {
    for (const t of r.rows) {
      console.log(`  ${t.table_name.padEnd(20)} ${t.trigger_name}${t.is_disabled ? " (disabled)" : ""}`);
    }
  }
  await db.destroy();
}
main().catch((e) => { console.error(e); process.exit(1); });
