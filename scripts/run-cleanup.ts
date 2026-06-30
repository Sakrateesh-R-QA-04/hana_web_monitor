/**
 * Invokes the dbo.hwm_run_monitoring_cleanup stored procedure and logs
 * the per-scope row counts. The procedure itself batches into 100K-
 * row deletes so the txn log stays bounded — see migration 003.
 *
 *   npm run db:cleanup
 *
 * Production scheduling: wire this to whichever scheduler you use
 * (SQL Agent job, Windows Task Scheduler, systemd-timer, cron).
 * Hourly cadence matches the Postgres-side pg_cron job.
 *
 * Exits 0 on success, 1 on any error. Prints a deterministic table
 * so log scrapers can parse it:
 *
 *   [cleanup] monitoring_logs.UP        deleted=123456
 *   [cleanup] monitoring_logs.DOWN      deleted=  4567
 *   [cleanup] alerts.RECOVERED          deleted=    89
 *   [cleanup] alerts.DOWN               deleted=     0
 *   [cleanup] total deleted: 128112 in 14823ms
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
  // The stored proc may run for minutes on a large logs table —
  // bump the per-request timeout before opening the pool.
  process.env.MSSQL_REQUEST_TIMEOUT_MS =
    process.env.MSSQL_REQUEST_TIMEOUT_MS ?? "600000"; // 10 min
  const { db } = await import("../db/index.js");

  const t0 = Date.now();
  let rows: Array<{ scope: string; deleted_rows: number }>;
  try {
    const result = await sql<{ scope: string; deleted_rows: number }>`
      EXEC dbo.hwm_run_monitoring_cleanup
    `.execute(db);
    rows = result.rows;
  } catch (e) {
    console.error("[cleanup] procedure failed:", (e as Error).message);
    await db.destroy();
    process.exit(1);
  }

  const elapsedMs = Date.now() - t0;
  let total = 0;
  for (const r of rows) {
    const n = Number(r.deleted_rows);
    total += n;
    console.log(
      `[cleanup] ${r.scope.padEnd(28)} deleted=${String(n).padStart(8)}`
    );
  }
  console.log(`[cleanup] total deleted: ${total} in ${elapsedMs}ms`);

  await db.destroy();
}

main().catch((e) => {
  console.error("[cleanup] fatal:", e);
  process.exit(1);
});
