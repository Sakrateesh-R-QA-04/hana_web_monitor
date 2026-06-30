/**
 * Surface any internal probe/monitor errors that landed in the DB
 * during the last 5 minutes.
 *
 *   npx tsx scripts/watch-monitor-errors.ts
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

  // status distribution in the window
  const byStatus = await sql<{ status: string; n: number }>`
    SELECT status, COUNT(*) AS n
    FROM dbo.hwm_monitoring_logs WITH (NOLOCK)
    WHERE checked_at >= DATEADD(MINUTE, -5, SYSUTCDATETIME())
    GROUP BY status
    ORDER BY n DESC
  `.execute(db);

  // any DOWN rows with an error_message (probe-side problem)
  const errRows = await sql<{ checked_at: Date; status: string; status_code: number | null; error_message: string | null; n: number }>`
    SELECT TOP 10
      checked_at, status, status_code,
      LEFT(ISNULL(error_message, ''), 120) AS error_message,
      0 AS n
    FROM dbo.hwm_monitoring_logs WITH (NOLOCK)
    WHERE checked_at >= DATEADD(MINUTE, -5, SYSUTCDATETIME())
      AND error_message IS NOT NULL
      AND error_message <> ''
    ORDER BY checked_at DESC
  `.execute(db);

  // distinct error-message patterns in the window
  const errPatterns = await sql<{ error_message: string; n: number }>`
    SELECT TOP 8
      LEFT(error_message, 80) AS error_message,
      COUNT(*) AS n
    FROM dbo.hwm_monitoring_logs WITH (NOLOCK)
    WHERE checked_at >= DATEADD(MINUTE, -5, SYSUTCDATETIME())
      AND error_message IS NOT NULL
      AND error_message <> ''
    GROUP BY LEFT(error_message, 80)
    ORDER BY COUNT(*) DESC
  `.execute(db);

  console.log(`\n=== monitoring_logs status distribution (last 5 min) ===`);
  for (const r of byStatus.rows) {
    console.log(`  ${r.status.padEnd(12)} ${String(r.n).padStart(7)}`);
  }

  console.log(`\n=== distinct error patterns (last 5 min, top 8) ===`);
  if (errPatterns.rows.length === 0) {
    console.log(`  (no error messages — every probe completed cleanly or returned a clean status code)`);
  } else {
    for (const r of errPatterns.rows) {
      console.log(`  ${String(r.n).padStart(5)} × ${r.error_message}`);
    }
  }

  console.log(`\n=== latest 10 error rows ===`);
  if (errRows.rows.length === 0) {
    console.log(`  (none)`);
  } else {
    for (const r of errRows.rows) {
      console.log(`  ${(r.checked_at as unknown as string)}  ${r.status}  http=${r.status_code ?? '-'}  ${r.error_message}`);
    }
  }

  await closeDb();
}
main().catch((e) => { console.error(e); process.exit(1); });
