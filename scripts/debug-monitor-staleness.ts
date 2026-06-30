/**
 * Diagnose "monitor hasn't run in N min" by inspecting routes.last_checked_at.
 * Shows the freshness distribution across all active routes and the most
 * recently / oldest checked routes.
 */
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

  const now = Date.now();

  console.log("\n=== Freshness buckets for active routes ===");
  const buckets = await sql<{
    total: number;
    never: number;
    fresh_1m: number;
    fresh_5m: number;
    fresh_15m: number;
    stale_30m: number;
    stale_1h: number;
    stale_4h: number;
    stale_24h: number;
    older: number;
  }>`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN last_checked_at IS NULL THEN 1 ELSE 0 END) AS never,
      SUM(CASE WHEN last_checked_at > DATEADD(minute,  -1, SYSUTCDATETIME()) THEN 1 ELSE 0 END) AS fresh_1m,
      SUM(CASE WHEN last_checked_at > DATEADD(minute,  -5, SYSUTCDATETIME()) THEN 1 ELSE 0 END) AS fresh_5m,
      SUM(CASE WHEN last_checked_at > DATEADD(minute, -15, SYSUTCDATETIME()) THEN 1 ELSE 0 END) AS fresh_15m,
      SUM(CASE WHEN last_checked_at <= DATEADD(minute, -15, SYSUTCDATETIME())
                AND last_checked_at >  DATEADD(minute, -30, SYSUTCDATETIME()) THEN 1 ELSE 0 END) AS stale_30m,
      SUM(CASE WHEN last_checked_at <= DATEADD(minute, -30, SYSUTCDATETIME())
                AND last_checked_at >  DATEADD(hour,    -1, SYSUTCDATETIME()) THEN 1 ELSE 0 END) AS stale_1h,
      SUM(CASE WHEN last_checked_at <= DATEADD(hour,   -1, SYSUTCDATETIME())
                AND last_checked_at >  DATEADD(hour,   -4, SYSUTCDATETIME()) THEN 1 ELSE 0 END) AS stale_4h,
      SUM(CASE WHEN last_checked_at <= DATEADD(hour,   -4, SYSUTCDATETIME())
                AND last_checked_at >  DATEADD(hour,  -24, SYSUTCDATETIME()) THEN 1 ELSE 0 END) AS stale_24h,
      SUM(CASE WHEN last_checked_at <= DATEADD(hour,  -24, SYSUTCDATETIME()) THEN 1 ELSE 0 END) AS older
    FROM dbo.hwm_routes
    WHERE is_active = 1
  `.execute(db);
  const b = buckets.rows[0];
  console.log(`  total active routes: ${b.total}`);
  console.log(`  fresh < 1 min:       ${b.fresh_1m}`);
  console.log(`  fresh < 5 min:       ${b.fresh_5m}`);
  console.log(`  fresh < 15 min:      ${b.fresh_15m}`);
  console.log(`  stale 15-30 min:     ${b.stale_30m}`);
  console.log(`  stale 30-60 min:     ${b.stale_1h}`);
  console.log(`  stale 1-4 hours:     ${b.stale_4h}`);
  console.log(`  stale 4-24 hours:    ${b.stale_24h}`);
  console.log(`  stale > 24 hours:    ${b.older}`);
  console.log(`  never checked:       ${b.never}`);

  console.log("\n=== 10 most-recently checked routes ===");
  const fresh = await sql<{
    name: string;
    path: string;
    last_status: string | null;
    last_checked_at: string;
    age_seconds: number;
  }>`
    SELECT TOP 10
      w.name,
      r.path,
      r.last_status,
      CONVERT(NVARCHAR(40), r.last_checked_at, 127) AS last_checked_at,
      DATEDIFF(second, r.last_checked_at, SYSUTCDATETIME()) AS age_seconds
    FROM dbo.hwm_routes r
    JOIN dbo.hwm_websites w ON w.id = r.website_id
    WHERE r.is_active = 1 AND r.last_checked_at IS NOT NULL
    ORDER BY r.last_checked_at DESC
  `.execute(db);
  for (const r of fresh.rows) {
    console.log(`  ${r.age_seconds}s ago  ${r.name}${r.path}  status=${r.last_status}`);
  }

  console.log("\n=== 10 oldest checks (active routes only) ===");
  const old = await sql<{
    name: string;
    path: string;
    last_status: string | null;
    last_checked_at: string | null;
    age_minutes: number | null;
  }>`
    SELECT TOP 10
      w.name,
      r.path,
      r.last_status,
      CONVERT(NVARCHAR(40), r.last_checked_at, 127) AS last_checked_at,
      DATEDIFF(minute, r.last_checked_at, SYSUTCDATETIME()) AS age_minutes
    FROM dbo.hwm_routes r
    JOIN dbo.hwm_websites w ON w.id = r.website_id
    WHERE r.is_active = 1
    ORDER BY r.last_checked_at ASC
  `.execute(db);
  for (const r of old.rows) {
    console.log(
      `  ${r.age_minutes === null ? "never" : r.age_minutes + "m"} ago  ${r.name}${r.path}  status=${r.last_status}`
    );
  }

  console.log("\n=== Last 5 monitoring_logs entries (proves the monitor is or isn't writing) ===");
  const logs = await sql<{
    checked_at: string;
    name: string;
    path: string;
    status: string;
    age_seconds: number;
  }>`
    SELECT TOP 5
      CONVERT(NVARCHAR(40), l.checked_at, 127) AS checked_at,
      w.name, r.path, l.status,
      DATEDIFF(second, l.checked_at, SYSUTCDATETIME()) AS age_seconds
    FROM dbo.hwm_monitoring_logs l WITH (READUNCOMMITTED)
    JOIN dbo.hwm_routes r ON r.id = l.route_id
    JOIN dbo.hwm_websites w ON w.id = r.website_id
    ORDER BY l.checked_at DESC
  `.execute(db);
  for (const l of logs.rows) {
    console.log(`  ${l.age_seconds}s ago  ${l.name}${l.path}  ${l.status}`);
  }

  await db.destroy();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
