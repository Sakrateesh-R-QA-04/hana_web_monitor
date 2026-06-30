/**
 * Count fresh UP → DOWN transitions in the last N hours to see whether
 * the immediate-Slack hook had anything to fire on.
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

  console.log("\n=== UP→DOWN alert rows (transitions) in the last 3 hours ===");
  const alerts = await sql<{
    alerts_since_restart: number;
    earliest: string | null;
    latest: string | null;
  }>`
    SELECT
      COUNT(*) AS alerts_since_restart,
      MIN(created_at) AS earliest,
      MAX(created_at) AS latest
    FROM dbo.hwm_alerts WITH (READUNCOMMITTED)
    WHERE type = 'DOWN' AND created_at >= DATEADD(HOUR, -3, SYSUTCDATETIME())
  `.execute(db);
  console.table(alerts.rows);

  console.log("\n=== Recent monitoring_logs that returned 4xx/5xx (last 30 min) ===");
  const logs = await sql<{
    n_total: number;
    n_4xx: number;
    n_5xx: number;
  }>`
    SELECT
      COUNT(*) AS n_total,
      SUM(CASE WHEN status_code BETWEEN 400 AND 499 THEN 1 ELSE 0 END) AS n_4xx,
      SUM(CASE WHEN status_code BETWEEN 500 AND 599 THEN 1 ELSE 0 END) AS n_5xx
    FROM dbo.hwm_monitoring_logs WITH (READUNCOMMITTED)
    WHERE checked_at >= DATEADD(MINUTE, -30, SYSUTCDATETIME())
      AND status_code IS NOT NULL
      AND status = 'DOWN'
  `.execute(db);
  console.table(logs.rows);

  console.log("\n=== Routes that already have last_status='DOWN' (already-broken inventory) ===");
  const inv = await sql<{ n: number }>`
    SELECT COUNT(*) AS n
    FROM dbo.hwm_routes WITH (READUNCOMMITTED)
    WHERE is_active = 1 AND last_status = 'DOWN'
  `.execute(db);
  console.table(inv.rows);

  console.log("\nReading:");
  console.log("  - If alerts_since_restart > 0: the transition gate IS firing; the issue is Slack-side.");
  console.log("  - If alerts_since_restart = 0 BUT n_4xx + n_5xx > 0: the transition gate is BLOCKING");
  console.log("    these probes because the route already had last_status='DOWN'. Nothing to fire.");

  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
