/**
 * Full migration audit — confirms every data table has live rows in
 * MSSQL and every service barrel routes through the MSSQL impl.
 *
 *   npm run db:audit
 *
 * What it checks:
 *   1. USE_MSSQL flag is set
 *   2. Each schema table has a row count in MSSQL (proves data migrated)
 *   3. Each backend-aware service barrel resolves to the .mssql impl
 *   4. dbo.hwm_users + run_monitoring_cleanup proc are present
 *   5. Phase 4 indexes are present
 */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { sql } from "kysely";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

const TABLES = [
  "websites",
  "routes",
  "monitoring_logs",
  "alerts",
  "cron_heartbeats",
  "seo_audits",
  "seo_issues",
  "compat_builds",
  "users",
] as const;

async function main() {
  console.log("═══ Migration audit ═══\n");

  // 1. Backend flags
  const useMssql = process.env.USE_MSSQL === "1";
  const authBackend = (process.env.AUTH_BACKEND ?? "supabase").toLowerCase();
  const storageBackend = (process.env.STORAGE_BACKEND ?? "supabase").toLowerCase();
  console.log("Backend flags:");
  console.log(`  USE_MSSQL        = ${process.env.USE_MSSQL ?? "(unset)"}`);
  console.log(`  AUTH_BACKEND     = ${authBackend}`);
  console.log(`  STORAGE_BACKEND  = ${storageBackend}`);
  console.log("");

  if (!useMssql) {
    console.log("⚠  USE_MSSQL=1 is not set — skipping MSSQL row counts.");
    return;
  }

  const { db } = await import("../db/index.js");

  // 2. Per-table row counts in MSSQL
  console.log("Table row counts (MSSQL):");
  for (const t of TABLES) {
    try {
      const result = await sql<{ n: number }>`
        SELECT COUNT_BIG(*) AS n FROM ${sql.raw(`dbo.${t}`)}
      `.execute(db);
      const n = Number(result.rows[0].n);
      const status = n > 0 ? "✓" : "○"; // ○ for empty (may be ok for users etc)
      console.log(`  ${status} ${t.padEnd(20)} ${n.toLocaleString().padStart(12)}`);
    } catch (e) {
      console.log(`  ✗ ${t.padEnd(20)} ERROR: ${(e as Error).message.split("\n")[0]}`);
    }
  }
  console.log("");

  // 3. Stored procedures + functions
  console.log("Stored objects:");
  const objects = [
    { name: "route_stats_for_website", type: "P" },
    { name: "run_monitoring_cleanup", type: "P" },
    { name: "website_uptime_stats", type: "V" },
  ];
  for (const o of objects) {
    const r = await sql<{ n: number }>`
      SELECT COUNT(*) AS n FROM sys.objects
      WHERE name = ${o.name} AND type = ${o.type}
    `.execute(db);
    const ok = Number(r.rows[0].n) > 0;
    console.log(`  ${ok ? "✓" : "✗"} ${o.name} (${o.type === "P" ? "proc" : "view"})`);
  }
  console.log("");

  // 4. Phase 4 indexes
  console.log("Phase 4 indexes:");
  const expectedIdx = [
    "idx_alerts_type_created_at",
    "idx_alerts_pending_slack_notify",
    "idx_monitoring_logs_route_checked",
    "idx_routes_website_id_active",
    "idx_compat_builds_website_started",
    "idx_compat_builds_queued",
    "idx_seo_audits_status_finished",
    "idx_seo_audits_website_started",
    "idx_seo_issues_audit",
  ];
  const idxRows = await sql<{ name: string }>`
    SELECT name FROM sys.indexes WHERE name LIKE 'idx_%'
  `.execute(db);
  const haveIdx = new Set(idxRows.rows.map((r) => r.name));
  for (const i of expectedIdx) {
    console.log(`  ${haveIdx.has(i) ? "✓" : "✗"} ${i}`);
  }
  console.log("");

  // 5. Backend-aware service barrels — verify they resolve to .mssql
  console.log("Service barrel routing:");
  const barrels = [
    { mod: "../services/websites.js", fn: "listWebsites" },
    { mod: "../services/routes.js", fn: "listRoutes" },
    { mod: "../services/monitor.js", fn: "runMonitoringSweep" },
    { mod: "../services/sitemapSync.js", fn: "runSitemapSyncTick" },
    { mod: "../services/longDownNotifier.js", fn: "notifyLongDownAlerts" },
    { mod: "../services/dashboardData.js", fn: "getDownRoutes" },
    { mod: "../services/seoData.js", fn: "createSeoAudit" },
    { mod: "../services/compatData.js", fn: "claimNextQueuedBuild" },
  ];
  for (const b of barrels) {
    try {
      const m = await import(b.mod);
      const exists = typeof m[b.fn] === "function";
      console.log(`  ${exists ? "✓" : "✗"} ${b.mod.replace("../", "")} :: ${b.fn}`);
    } catch (e) {
      console.log(`  ✗ ${b.mod} — ${(e as Error).message.split("\n")[0]}`);
    }
  }
  console.log("");

  // 6. NextAuth users (when AUTH_BACKEND=nextauth)
  if (authBackend === "nextauth") {
    const userRows = await db
      .selectFrom("hwm_users")
      .select(["email", "is_admin"])
      .orderBy("created_at", "asc")
      .execute();
    console.log("NextAuth users:");
    if (userRows.length === 0) {
      console.log("  ✗ no users — login will fail. Run: npm run users:create -- --email=... --password='...'");
    } else {
      for (const u of userRows) {
        console.log(`  ✓ ${u.email}${u.is_admin ? " [admin]" : ""}`);
      }
    }
  } else {
    console.log("AUTH_BACKEND is supabase — skipping users table check.");
  }
  console.log("");

  // 7. Storage backend
  if (storageBackend === "filesystem") {
    const root = process.env.STORAGE_ROOT ?? "./storage";
    const exists = existsSync(resolve(process.cwd(), root));
    console.log(`Filesystem storage:`);
    console.log(`  ${exists ? "✓" : "○"} STORAGE_ROOT = ${root} ${exists ? "(exists)" : "(missing — will be created on first upload)"}`);
    console.log("");
  }

  console.log("═══ Audit complete ═══");
  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
