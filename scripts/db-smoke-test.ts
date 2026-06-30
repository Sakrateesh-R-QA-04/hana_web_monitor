/**
 * Quick connectivity + type-safety smoke test for the new MSSQL db
 * layer. Run with:
 *
 *   npm run db:smoke
 *
 * What it does:
 *   1. Connects via the Kysely instance.
 *   2. SELECTs server version (proves the wire is up).
 *   3. SELECTs a couple rows from `websites` (proves type safety —
 *      the result is fully typed, no `any` anywhere).
 *   4. Counts every table (proves all tables are reachable).
 *   5. Runs a stored-proc call to validate RPC translation
 *      (route_stats_for_website).
 *   6. Reads the route_uptime_stats VIEW via raw sql.
 *   7. Closes the pool cleanly.
 *
 * If everything prints ✓ marks, Phase 1 plumbing works and you can
 * start converting service files to use `db` instead of Supabase.
 */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { sql } from "kysely";

// Load env files BEFORE importing the db module (which reads them).
for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

async function main() {
  // db is imported dynamically so dotenv has had a chance to populate
  // process.env before db/index.ts reads MSSQL_* on module load.
  const { db, closeDb } = await import("../db/index.js");

  console.log("→ Connecting to MSSQL via Kysely…");

  // 1. Server version
  const verRes = await sql<{
    version: string;
  }>`select @@VERSION as version`.execute(db);
  console.log(`  ✓ connected — ${verRes.rows[0].version.split("\n")[0]}`);

  // 2. Fully-typed SELECT
  const sites = await db
    .selectFrom("hwm_websites")
    .select(["id", "name", "base_url", "is_active"])
    .orderBy("name")
    .offset(0)
    .fetch(3)
    .execute();
  console.log(`  ✓ websites SELECT ok — ${sites.length} row(s)`);
  for (const w of sites) {
    console.log(
      `      ${w.name.padEnd(40)}  ${w.base_url.slice(0, 50).padEnd(52)}  active=${w.is_active}`
    );
  }

  // 3. Per-table count
  const tables = [
    "hwm_websites",
    "hwm_routes",
    "hwm_monitoring_logs",
    "hwm_alerts",
    "hwm_cron_heartbeats",
    "hwm_seo_audits",
    "hwm_seo_issues",
    "hwm_compat_builds",
  ] as const;

  console.log("\n→ Per-table counts:");
  for (const t of tables) {
    const rows = await db
      .selectFrom(t)
      .select((eb) => eb.fn.countAll().as("n"))
      .execute();
    console.log(`  ${t.padEnd(20)} ${String(rows[0].n).padStart(12)}`);
  }

  // 4. Stored-procedure call (RPC equivalent)
  console.log("\n→ Stored-procedure call — route_stats_for_website:");
  const firstSite = sites[0];
  if (firstSite) {
    const stats = await sql<{
      route_id: string;
      uptime_24h: number;
      checks_24h: number;
    }>`
      EXEC dbo.route_stats_for_website @p_website_id = ${firstSite.id}
    `.execute(db);
    console.log(
      `  ✓ ${stats.rows.length} route stats returned for ${firstSite.name}`
    );
    if (stats.rows.length > 0) {
      const r = stats.rows[0];
      console.log(
        `      sample: route ${r.route_id.slice(0, 8)}…  ${r.checks_24h} checks  ${r.uptime_24h}% uptime`
      );
    }
  }

  // 5. View read via raw sql
  console.log("\n→ View read — website_uptime_stats:");
  const stats = await sql<{
    website_id: string;
    uptime_24h: number;
    route_count: number;
    routes_down: number;
  }>`SELECT website_id, uptime_24h, route_count, routes_down FROM dbo.website_uptime_stats`.execute(
    db
  );
  console.log(`  ✓ ${stats.rows.length} site uptime row(s)`);
  for (const row of stats.rows.slice(0, 3)) {
    console.log(
      `      ${row.website_id.slice(0, 8)}…  ${row.uptime_24h}% uptime  ${row.routes_down}/${row.route_count} down`
    );
  }

  // 6. JOIN — the kind of query monitor.ts will need.
  console.log("\n→ JOIN test — recent monitoring_logs with route info:");
  const recent = await db
    .selectFrom("hwm_monitoring_logs")
    .innerJoin("hwm_routes", "hwm_routes.id", "hwm_monitoring_logs.route_id")
    .innerJoin("hwm_websites", "hwm_websites.id", "hwm_monitoring_logs.website_id")
    .select([
      "hwm_monitoring_logs.id",
      "hwm_websites.name as site_name",
      "hwm_routes.path",
      "hwm_monitoring_logs.status",
      "hwm_monitoring_logs.checked_at",
    ])
    .orderBy("hwm_monitoring_logs.checked_at", "desc")
    .offset(0)
    .fetch(5)
    .execute();
  console.log(`  ✓ ${recent.length} recent log row(s)`);
  for (const r of recent) {
    // checked_at is a string here (DateToIsoStringPlugin converted it).
    console.log(
      `      ${r.checked_at}  ${r.site_name}${r.path}  ${r.status}`
    );
  }

  console.log("\n✓ All checks passed. Phase 1 connection layer is healthy.");

  await closeDb();
}

main().catch((e) => {
  console.error("\n✗ Smoke test failed:", e);
  process.exit(1);
});
