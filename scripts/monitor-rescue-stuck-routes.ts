/**
 * One-shot recovery for routes that the old 5s tight-timeout stranded
 * in DOWN.
 *
 * Rationale
 * ─────────
 * Before the timeout bump, sites that legitimately respond in 6-10s
 * flipped to DOWN once during a noisy sweep and then never recovered:
 * each subsequent check hit the 5s window and timed out, keeping them
 * DOWN indefinitely.
 *
 * With the timeout bumped to 10s they will recover on their own — but
 * only after their next two clean checks. With 102k routes and a 3000-
 * per-sweep cap that's many hours. This script accelerates that by
 * resetting `last_status` from DOWN → NULL for routes whose recent
 * failures look network-flap-shaped (timeouts only), so the next
 * monitor sweep uses the 15s healthy window and gives them a real
 * chance.
 *
 * Safe to re-run. Dry-run by default — pass `--apply` to commit.
 *
 *   npx tsx scripts/monitor-rescue-stuck-routes.ts          # dry-run
 *   npx tsx scripts/monitor-rescue-stuck-routes.ts --apply  # commit
 */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { sql } from "kysely";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

const APPLY = process.argv.includes("--apply");

async function main() {
  const { db } = await import("../db/index.js");

  // Strategy: find DOWN routes whose LATEST log entry was a timeout
  // (or has no log at all). These are the ones most likely stranded by
  // the old 5s tight-timeout. Genuinely-broken routes (HTTP 4xx/5xx,
  // ECONNREFUSED, DNS failures) get a *real* error_message and are
  // left alone — they'll alert again on the next sweep if still bad.
  const stuck = await sql<{
    id: string;
    name: string;
    path: string;
    latest_error: string | null;
  }>`
    WITH ranked AS (
      SELECT
        ml.route_id,
        ml.status,
        ml.error_message,
        ROW_NUMBER() OVER (PARTITION BY ml.route_id ORDER BY ml.checked_at DESC) AS rn
      FROM dbo.hwm_monitoring_logs ml
      WHERE ml.checked_at >= DATEADD(HOUR, -24, SYSUTCDATETIME())
    ),
    latest AS (
      SELECT route_id, status, error_message
      FROM ranked
      WHERE rn = 1
    )
    SELECT
      r.id,
      w.name,
      r.path,
      l.error_message AS latest_error
    FROM dbo.hwm_routes r
    JOIN dbo.hwm_websites w ON w.id = r.website_id
    LEFT JOIN latest l ON l.route_id = r.id
    WHERE r.last_status = 'DOWN'
      AND (
        l.error_message LIKE '%Timeout%'   -- timed out last time
        OR l.error_message IS NULL          -- no recent log (cold start)
      )
  `.execute(db);

  console.log(
    `Found ${stuck.rows.length} DOWN routes whose LATEST log was a timeout (or no log at all).`
  );

  if (stuck.rows.length === 0) {
    console.log("Nothing to rescue.");
    await db.destroy();
    return;
  }

  // Group by site so the sample isn't 26k rows of the same site over and over.
  const bySite = new Map<string, number>();
  for (const r of stuck.rows) {
    bySite.set(r.name, (bySite.get(r.name) ?? 0) + 1);
  }
  const sorted = [...bySite.entries()].sort((a, b) => b[1] - a[1]);
  console.log("\nTop 15 sites by stuck-route count:");
  for (const [name, n] of sorted.slice(0, 15)) {
    console.log(`  ${name.padEnd(36).slice(0, 36)}  ${n} routes`);
  }

  if (!APPLY) {
    console.log("\n[dry-run] Re-run with --apply to reset last_status → NULL.");
    await db.destroy();
    return;
  }

  const ids = stuck.rows.map((r) => r.id);
  // Chunk the UPDATE to keep the IN-list manageable on MSSQL.
  const CHUNK = 500;
  let reset = 0;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const slice = ids.slice(i, i + CHUNK);
    const r = await db
      .updateTable("hwm_routes")
      .set({ last_status: null })
      .where("id", "in", slice)
      .executeTakeFirst();
    reset += Number(r?.numUpdatedRows ?? 0);
  }
  console.log(`\n✓ Reset last_status → NULL on ${reset} route(s).`);
  console.log(
    "They'll get the 15s healthy timeout on the next monitor sweep and either come back UP or fail with a real error message."
  );
  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
