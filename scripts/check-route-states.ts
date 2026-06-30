/** Inspect what last_status the routes ACTUALLY have. */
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

  console.log("Route counts by last_status:");
  const states = await sql<{ last_status: string | null; n: number }>`
    SELECT last_status, COUNT_BIG(*) AS n
    FROM dbo.hwm_routes
    WHERE is_active = 1
    GROUP BY last_status
    ORDER BY n DESC
  `.execute(db);
  for (const r of states.rows) {
    console.log(`  ${String(r.last_status ?? "(null)").padEnd(8)} ${r.n}`);
  }
  console.log("");

  console.log("Recent-15min logs by status:");
  const logs = await sql<{ status: string; n: number }>`
    SELECT status, COUNT_BIG(*) AS n
    FROM dbo.hwm_monitoring_logs
    WHERE checked_at >= DATEADD(MINUTE, -15, SYSUTCDATETIME())
    GROUP BY status
  `.execute(db);
  for (const r of logs.rows) {
    console.log(`  ${r.status.padEnd(8)} ${r.n}`);
  }
  console.log("");

  console.log("Sites where >=80% of last-30min routes are timing out:");
  const flap = await sql<{
    name: string;
    base_url: string;
    routes_checked: number;
    timeouts: number;
    ups: number;
    other_downs: number;
  }>`
    WITH last30 AS (
      SELECT DISTINCT ml.route_id, ml.status, ml.error_message, ml.website_id
      FROM dbo.hwm_monitoring_logs ml
      WHERE ml.checked_at >= DATEADD(MINUTE, -30, SYSUTCDATETIME())
    )
    SELECT TOP 25
      w.name,
      w.base_url,
      COUNT(*) AS routes_checked,
      SUM(CASE WHEN l.error_message LIKE '%Timeout%' THEN 1 ELSE 0 END) AS timeouts,
      SUM(CASE WHEN l.status = 'UP' THEN 1 ELSE 0 END) AS ups,
      SUM(CASE WHEN l.status = 'DOWN' AND (l.error_message NOT LIKE '%Timeout%' OR l.error_message IS NULL) THEN 1 ELSE 0 END) AS other_downs
    FROM dbo.hwm_websites w
    JOIN last30 l ON l.website_id = w.id
    GROUP BY w.id, w.name, w.base_url
    HAVING SUM(CASE WHEN l.error_message LIKE '%Timeout%' THEN 1 ELSE 0 END) * 5 >= COUNT(*) * 4
    ORDER BY timeouts DESC
  `.execute(db);
  for (const r of flap.rows) {
    console.log(
      `  ${r.name.padEnd(30).slice(0, 30)}  ${String(r.timeouts).padStart(4)} timeouts / ${String(r.ups).padStart(3)} UP / ${String(r.other_downs).padStart(3)} other  ${r.base_url.slice(0, 40)}`
    );
  }
  await db.destroy();
}

main().catch((e) => { console.error(e); process.exit(1); });
