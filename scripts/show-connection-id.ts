/**
 * Prove exactly which SQL Server instance + DB the app is connected to.
 * Output the connection details from .env.local, then ask the server
 * itself for @@SERVERNAME, DB_NAME(), and the table list.
 *
 *   npx tsx scripts/show-connection-id.ts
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
  console.log(`\n=== from .env.local (what the app is configured to use) ===`);
  console.log(`  MSSQL_SERVER   : ${process.env.MSSQL_SERVER}`);
  console.log(`  MSSQL_INSTANCE : ${process.env.MSSQL_INSTANCE ?? "(default)"}`);
  console.log(`  MSSQL_PORT     : ${process.env.MSSQL_PORT ?? "(default)"}`);
  console.log(`  MSSQL_DATABASE : ${process.env.MSSQL_DATABASE}`);
  console.log(`  MSSQL_USER     : ${process.env.MSSQL_USER}`);

  const { db, closeDb } = await import("../db/index.js");

  const id = await sql<{
    server_name: string;
    instance_name: string | null;
    machine_name: string;
    db_name: string;
    edition: string;
  }>`
    SELECT
      @@SERVERNAME                                  AS server_name,
      SERVERPROPERTY('InstanceName')                AS instance_name,
      SERVERPROPERTY('MachineName')                 AS machine_name,
      DB_NAME()                                     AS db_name,
      CAST(SERVERPROPERTY('Edition') AS NVARCHAR)   AS edition
  `.execute(db);

  console.log(`\n=== from the SQL Server itself (what we actually connected to) ===`);
  const r = id.rows[0];
  console.log(`  Machine        : ${r.machine_name}`);
  console.log(`  @@SERVERNAME   : ${r.server_name}`);
  console.log(`  Instance       : ${r.instance_name ?? "(default)"}`);
  console.log(`  Edition        : ${r.edition}`);
  console.log(`  DB_NAME()      : ${r.db_name}`);

  const tbls = await sql<{ name: string }>`
    SELECT name FROM sys.tables WHERE is_ms_shipped = 0 ORDER BY name
  `.execute(db);

  console.log(`\n=== tables in ${r.db_name} (${tbls.rows.length}) ===`);
  for (const t of tbls.rows) {
    console.log(`  ${t.name}`);
  }

  // Also list ALL databases on this instance — to check there isn't a
  // second `hana_web_monitor` (or pre-rename copy) sitting elsewhere.
  const dbs = await sql<{ name: string; state_desc: string }>`
    SELECT name, state_desc FROM sys.databases
    WHERE database_id > 4
    ORDER BY name
  `.execute(db);
  console.log(`\n=== all user databases on this instance ===`);
  for (const d of dbs.rows) {
    console.log(`  ${d.name.padEnd(40)} ${d.state_desc}`);
  }

  await closeDb();
}
main().catch((e) => { console.error(e); process.exit(1); });
