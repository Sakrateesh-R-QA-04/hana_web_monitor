/**
 * Quick health probe of the background monitor daemon:
 *   - most-recent monitoring_logs.checked_at  → proves monitor.ts is sweeping
 *   - cron_heartbeats latest                  → proves the scheduler tick is alive
 *   - rows inserted into monitoring_logs in the last 60s
 *   - rows inserted into alerts in the last 60s
 *
 *   npx tsx scripts/watch-daemon-activity.ts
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

  const latestLog = await sql<{ checked_at: Date; n: number }>`
    SELECT TOP 1 checked_at, 0 AS n FROM dbo.hwm_monitoring_logs ORDER BY checked_at DESC
  `.execute(db);

  const recent60 = await sql<{ n: number }>`
    SELECT COUNT(*) AS n
    FROM dbo.hwm_monitoring_logs WITH (NOLOCK)
    WHERE checked_at >= DATEADD(SECOND, -60, SYSUTCDATETIME())
  `.execute(db);

  const recentAlerts = await sql<{ n: number }>`
    SELECT COUNT(*) AS n
    FROM dbo.hwm_alerts WITH (NOLOCK)
    WHERE created_at >= DATEADD(SECOND, -60, SYSUTCDATETIME())
  `.execute(db);

  const hb = await sql<{ name: string; last_seen_at: Date }>`
    SELECT TOP 5 name, last_seen_at
    FROM dbo.hwm_cron_heartbeats WITH (NOLOCK)
    ORDER BY last_seen_at DESC
  `.execute(db);

  const now = new Date();
  const last = latestLog.rows[0]?.checked_at as unknown as string | undefined;
  const lastAgeSec = last ? Math.round((now.getTime() - new Date(last).getTime()) / 1000) : -1;

  console.log(`now            : ${now.toISOString()}`);
  console.log(`latest log     : ${last ?? "(none)"}  (${lastAgeSec}s ago)`);
  console.log(`logs/last 60s  : ${recent60.rows[0].n}`);
  console.log(`alerts/last 60s: ${recentAlerts.rows[0].n}`);
  console.log(`heartbeats:`);
  for (const r of hb.rows) {
    const ageSec = Math.round((now.getTime() - new Date(r.last_seen_at as unknown as string).getTime()) / 1000);
    console.log(`  ${r.name.padEnd(28)}  ${ageSec.toString().padStart(5)}s ago`);
  }

  await closeDb();
}
main().catch((e) => { console.error(e); process.exit(1); });
