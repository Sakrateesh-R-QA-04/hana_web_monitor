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
  const rows = await sql<{ name: string }>`
    SELECT name FROM sys.tables ORDER BY name
  `.execute(db);
  console.log("\n=== sys.tables on the local DB ===");
  for (const r of rows.rows) console.log("  " + r.name);
  console.log(`\n  total: ${rows.rows.length}`);
  await db.destroy();
}
main().catch((e) => { console.error(e); process.exit(1); });
