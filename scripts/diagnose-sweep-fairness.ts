/**
 * Diagnose WHY the monitor sweep isn't keeping individual sites fresh.
 *
 * Hypothesis under test: a small number of large sites monopolise the
 * MONITOR_MAX_PER_SWEEP budget because their thousands of stale routes
 * always end up at the top of the staleness sort — even with the
 * per-site cap I just added, only 15 sites get a turn per sweep, and
 * those 15 are the same ones over and over.
 *
 * What this script reports:
 *   1. Fleet shape — active websites, active routes, routes per site
 *      histogram (so we know whether a few mega-sites are inflating
 *      the queue).
 *   2. Per-site staleness — how old the OLDEST route is for each site,
 *      sorted descending. Tells us which sites would be picked first.
 *   3. Per-site freshness — how old the YOUNGEST route is for each
 *      site. This is what the dashboard's "Last checked" shows. If
 *      this is high, the site appears Stale.
 *   4. Capacity-vs-demand model — given interval_minutes per site,
 *      compute how many probes/min the fleet requires vs what
 *      MONITOR_MAX_PER_SWEEP provides.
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

  // 1. Fleet shape.
  const fleet = await sql<{
    websites: number;
    routes: number;
    p50: number;
    p95: number;
    p99: number;
    max: number;
    avg: number;
  }>`
    WITH per_site AS (
      SELECT website_id, COUNT(*) AS n
      FROM dbo.hwm_routes WITH (READUNCOMMITTED)
      WHERE is_active = 1
      GROUP BY website_id
    )
    SELECT TOP 1
      (SELECT COUNT(*) FROM dbo.hwm_websites WITH (READUNCOMMITTED) WHERE is_active = 1) AS websites,
      (SELECT COUNT(*) FROM dbo.hwm_routes   WITH (READUNCOMMITTED) WHERE is_active = 1) AS routes,
      PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY n) OVER () AS p50,
      PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY n) OVER () AS p95,
      PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY n) OVER () AS p99,
      MAX(n) OVER () AS max,
      AVG(CAST(n AS FLOAT)) OVER () AS avg
    FROM per_site
  `.execute(db);
  const f = fleet.rows[0];
  console.log("\n=== Fleet shape ===");
  console.log(`  active websites:        ${f?.websites ?? 0}`);
  console.log(`  active routes:          ${f?.routes ?? 0}`);
  console.log(`  routes/site p50:        ${Math.round(Number(f?.p50 ?? 0))}`);
  console.log(`  routes/site p95:        ${Math.round(Number(f?.p95 ?? 0))}`);
  console.log(`  routes/site p99:        ${Math.round(Number(f?.p99 ?? 0))}`);
  console.log(`  routes/site max:        ${Math.round(Number(f?.max ?? 0))}`);
  console.log(`  routes/site avg:        ${Math.round(Number(f?.avg ?? 0))}`);

  // 2. Top 15 fattest sites — these are the candidates to monopolise.
  const fattest = await sql<{
    name: string;
    base_url: string;
    interval_minutes: number;
    route_count: number;
    oldest_age_min: number;
    newest_age_min: number;
  }>`
    SELECT TOP 15
      w.name,
      w.base_url,
      w.interval_minutes,
      COUNT(r.id)                                                                   AS route_count,
      DATEDIFF(MINUTE, MIN(r.last_checked_at), SYSUTCDATETIME())                    AS oldest_age_min,
      DATEDIFF(MINUTE, MAX(r.last_checked_at), SYSUTCDATETIME())                    AS newest_age_min
    FROM dbo.hwm_websites w WITH (READUNCOMMITTED)
    JOIN dbo.hwm_routes   r WITH (READUNCOMMITTED) ON r.website_id = w.id
    WHERE w.is_active = 1 AND r.is_active = 1
    GROUP BY w.id, w.name, w.base_url, w.interval_minutes
    ORDER BY COUNT(r.id) DESC
  `.execute(db);
  console.log("\n=== Top 15 sites by route count (these monopolise the queue) ===");
  console.log(`  ${"name".padEnd(32)}  routes  interval  oldest_age  newest_age`);
  for (const r of fattest.rows) {
    console.log(
      `  ${r.name.padEnd(32).slice(0, 32)}  ${String(r.route_count).padStart(5)}  ${String(r.interval_minutes).padStart(4)} min  ${String(r.oldest_age_min ?? "—").padStart(7)} min  ${String(r.newest_age_min ?? "—").padStart(7)} min`
    );
  }

  // 3. Per-site freshness distribution — what the dashboard shows as
  // "Last checked". This is the ACTUAL Stale signal.
  const freshness = await sql<{
    fresh_lt_5: number;
    fresh_5_15: number;
    fresh_15_30: number;
    fresh_30_60: number;
    fresh_60_plus: number;
    never: number;
  }>`
    WITH site_freshness AS (
      SELECT
        w.id,
        DATEDIFF(MINUTE, MAX(r.last_checked_at), SYSUTCDATETIME()) AS newest_age_min,
        COUNT(r.last_checked_at) AS checked_routes
      FROM dbo.hwm_websites w WITH (READUNCOMMITTED)
      LEFT JOIN dbo.hwm_routes r WITH (READUNCOMMITTED) ON r.website_id = w.id AND r.is_active = 1
      WHERE w.is_active = 1
      GROUP BY w.id
    )
    SELECT
      SUM(CASE WHEN newest_age_min < 5                          THEN 1 ELSE 0 END) AS fresh_lt_5,
      SUM(CASE WHEN newest_age_min BETWEEN 5 AND 14             THEN 1 ELSE 0 END) AS fresh_5_15,
      SUM(CASE WHEN newest_age_min BETWEEN 15 AND 29            THEN 1 ELSE 0 END) AS fresh_15_30,
      SUM(CASE WHEN newest_age_min BETWEEN 30 AND 59            THEN 1 ELSE 0 END) AS fresh_30_60,
      SUM(CASE WHEN newest_age_min >= 60                        THEN 1 ELSE 0 END) AS fresh_60_plus,
      SUM(CASE WHEN newest_age_min IS NULL OR checked_routes=0  THEN 1 ELSE 0 END) AS never
    FROM site_freshness
  `.execute(db);
  const fr = freshness.rows[0];
  console.log("\n=== Per-site freshness (newest route's age — the dashboard signal) ===");
  console.log(`  < 5 min:        ${fr?.fresh_lt_5 ?? 0}  sites (fresh)`);
  console.log(`  5-15 min:       ${fr?.fresh_5_15 ?? 0}  sites`);
  console.log(`  15-30 min:      ${fr?.fresh_15_30 ?? 0}  sites  ← Stale appears here for 5-min sites`);
  console.log(`  30-60 min:      ${fr?.fresh_30_60 ?? 0}  sites  ← Stale for 5-15 min interval sites`);
  console.log(`  60+ min:        ${fr?.fresh_60_plus ?? 0}  sites  ← Stale across the board`);
  console.log(`  never checked:  ${fr?.never ?? 0}`);

  // 4. Sweep selection model — simulate what the current algorithm picks.
  const PER_SITE_PER_SWEEP = 50;
  const MONITOR_MAX_PER_SWEEP = 750;
  const dueSites = await sql<{
    website_id: string;
    name: string;
    interval_minutes: number;
    due_count: number;
    oldest_check: string | null;
  }>`
    SELECT
      w.id                                                  AS website_id,
      w.name                                                AS name,
      w.interval_minutes                                    AS interval_minutes,
      SUM(CASE
        WHEN r.last_checked_at IS NULL THEN 1
        WHEN DATEDIFF(SECOND, r.last_checked_at, SYSUTCDATETIME())
             >= w.interval_minutes * 60 - 1 THEN 1
        ELSE 0
      END)                                                  AS due_count,
      MIN(r.last_checked_at)                                AS oldest_check
    FROM dbo.hwm_websites w WITH (READUNCOMMITTED)
    LEFT JOIN dbo.hwm_routes r WITH (READUNCOMMITTED) ON r.website_id = w.id AND r.is_active = 1
    WHERE w.is_active = 1
    GROUP BY w.id, w.name, w.interval_minutes
    HAVING SUM(CASE
        WHEN r.last_checked_at IS NULL THEN 1
        WHEN DATEDIFF(SECOND, r.last_checked_at, SYSUTCDATETIME())
             >= w.interval_minutes * 60 - 1 THEN 1
        ELSE 0
      END) > 0
    ORDER BY MIN(r.last_checked_at) ASC
  `.execute(db);

  console.log("\n=== Sweep selection model ===");
  console.log(`  sites with at least one due route:  ${dueSites.rows.length}`);
  let budget = MONITOR_MAX_PER_SWEEP;
  const picked: string[] = [];
  for (const s of dueSites.rows) {
    if (budget <= 0) break;
    const take = Math.min(Number(s.due_count), PER_SITE_PER_SWEEP, budget);
    picked.push(`${s.name} (take ${take} of ${s.due_count} due, oldest ${s.oldest_check ?? "NULL"})`);
    budget -= take;
  }
  console.log(`  with PER_SITE_PER_SWEEP=${PER_SITE_PER_SWEEP} and budget=${MONITOR_MAX_PER_SWEEP}:`);
  console.log(`  this sweep would touch ${picked.length} sites`);
  console.log(`  → starves ${dueSites.rows.length - picked.length} sites this sweep`);
  console.log("\n  first 15 picks:");
  for (const p of picked.slice(0, 15)) {
    console.log(`    - ${p}`);
  }

  // 5. Capacity vs demand.
  const demand = await sql<{
    probes_per_min_needed: number;
  }>`
    SELECT
      SUM(CAST(route_count AS FLOAT) / NULLIF(interval_minutes, 0)) AS probes_per_min_needed
    FROM (
      SELECT w.interval_minutes, COUNT(r.id) AS route_count
      FROM dbo.hwm_websites w WITH (READUNCOMMITTED)
      JOIN dbo.hwm_routes r WITH (READUNCOMMITTED) ON r.website_id = w.id
      WHERE w.is_active = 1 AND r.is_active = 1
      GROUP BY w.id, w.interval_minutes
    ) per_site
  `.execute(db);
  const demanded = Math.round(Number(demand.rows[0]?.probes_per_min_needed ?? 0));
  const capacity = MONITOR_MAX_PER_SWEEP; // per minute, since sweep is 60s
  console.log("\n=== Capacity vs demand ===");
  console.log(`  required probes/min (sum of routes/interval):   ${demanded}`);
  console.log(`  capacity probes/min (MONITOR_MAX_PER_SWEEP):    ${capacity}`);
  console.log(`  ratio:                                          ${(demanded / capacity).toFixed(1)}×`);
  if (demanded > capacity) {
    console.log("  ⚠ DEMAND EXCEEDS CAPACITY — Stale is inevitable for short-interval sites.");
  } else {
    console.log("  ✓ Capacity sufficient — Stale is a FAIRNESS bug, not a capacity bug.");
  }

  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
