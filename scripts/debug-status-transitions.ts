/** Count DOWN→UP transitions since the TLS fix went live (~last 15 min). */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

async function main() {
  const { db } = await import("../db/index.js");
  const { sql } = await import("kysely");

  console.log("\n=== Current routes.last_status distribution ===");
  const dist = await sql<{ last_status: string | null; cnt: number }>`
    SELECT ISNULL(last_status, '(null)') AS last_status, COUNT(*) AS cnt
    FROM dbo.hwm_routes WHERE is_active = 1
    GROUP BY last_status
    ORDER BY cnt DESC
  `.execute(db);
  for (const r of dist.rows) console.log(`  ${String(r.last_status).padEnd(8)} ${r.cnt}`);

  console.log("\n=== monitoring_logs status in the last 15 minutes ===");
  const recent = await sql<{ status: string; cnt: number }>`
    SELECT status, COUNT(*) AS cnt
    FROM dbo.hwm_monitoring_logs WITH (READUNCOMMITTED)
    WHERE checked_at > DATEADD(minute, -15, SYSUTCDATETIME())
    GROUP BY status
    ORDER BY cnt DESC
  `.execute(db);
  for (const r of recent.rows) console.log(`  ${r.status.padEnd(8)} ${r.cnt}`);

  console.log("\n=== Alerts of type RECOVERED in last 15 min (DOWN→UP confirmations) ===");
  const recovered = await sql<{ cnt: number }>`
    SELECT COUNT(*) AS cnt
    FROM dbo.hwm_alerts WITH (READUNCOMMITTED)
    WHERE type = 'RECOVERED' AND created_at > DATEADD(minute, -15, SYSUTCDATETIME())
  `.execute(db);
  console.log(`  RECOVERED alerts: ${recovered.rows[0].cnt}`);

  console.log("\n=== Sample 5 most-recent RECOVERED alerts ===");
  const sampleRecovered = await sql<{
    name: string;
    path: string;
    created_at: string;
    message: string | null;
  }>`
    SELECT TOP 5
      w.name, r.path,
      CONVERT(NVARCHAR(40), a.created_at, 127) AS created_at,
      a.message
    FROM dbo.hwm_alerts a WITH (READUNCOMMITTED)
    JOIN dbo.hwm_routes r ON r.id = a.route_id
    JOIN dbo.hwm_websites w ON w.id = r.website_id
    WHERE a.type = 'RECOVERED'
    ORDER BY a.created_at DESC
  `.execute(db);
  for (const a of sampleRecovered.rows) {
    console.log(`  ${a.created_at}  ${a.name}${a.path}  ${a.message ?? ""}`);
  }

  await db.destroy();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
