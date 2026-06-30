/**
 * Probe-vs-DB latency report — proves which layer is slow when a route
 * gets logged as DOWN.
 *
 * Reads the new diagnostic columns added in migration 009:
 *   probe_started_at — Node clock at fetch start
 *   error_source     — classified failure bucket
 *
 * From those plus the existing response_ms and checked_at it derives:
 *
 *   probe duration   = response_ms                       (target/network)
 *   db write lag     = checked_at − probe_started_at − response_ms
 *                                                       (DB queue + write)
 *
 * If probe p95 is high while db_write p95 stays flat → the target sites
 * are slow.
 * If db_write p95 climbs into the seconds → the DB is the queue, exactly
 * the symptom migration 008 documented (S-locks on routes/websites
 * blocking the monitor's UPDATE).
 *
 * Usage:
 *   npx tsx scripts/probe-timing-report.ts          # last 15 min
 *   npx tsx scripts/probe-timing-report.ts 60       # last 60 min
 */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { sql } from "kysely";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

const WINDOW_MIN = Math.max(1, Number(process.argv[2]) || 15);

async function main() {
  const { db } = await import("../db/index.js");

  // Percentiles via PERCENTILE_CONT — SQL Server supports it as a
  // window function (must be paired with OVER()). We compute p50/p95/
  // p99/max for probe duration and DB write lag, plus the count of
  // rows the new instrumentation has populated so far.
  const stats = await sql<{
    n: number;
    probe_p50: number | null;
    probe_p95: number | null;
    probe_p99: number | null;
    probe_max: number | null;
    db_p50: number | null;
    db_p95: number | null;
    db_p99: number | null;
    db_max: number | null;
  }>`
    WITH timed AS (
      SELECT
        response_ms                                            AS probe_ms,
        DATEDIFF_BIG(
          MILLISECOND,
          DATEADD(MILLISECOND, ISNULL(response_ms, 0), probe_started_at),
          checked_at
        )                                                      AS db_ms
      FROM dbo.hwm_monitoring_logs WITH (READUNCOMMITTED)
      WHERE checked_at >= DATEADD(MINUTE, -${sql.raw(String(WINDOW_MIN))}, SYSUTCDATETIME())
        AND probe_started_at IS NOT NULL
    )
    SELECT TOP 1
      COUNT_BIG(*) OVER ()                                                          AS n,
      PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY probe_ms) OVER ()                AS probe_p50,
      PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY probe_ms) OVER ()                AS probe_p95,
      PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY probe_ms) OVER ()                AS probe_p99,
      MAX(probe_ms) OVER ()                                                         AS probe_max,
      PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY CAST(db_ms AS FLOAT)) OVER ()    AS db_p50,
      PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY CAST(db_ms AS FLOAT)) OVER ()    AS db_p95,
      PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY CAST(db_ms AS FLOAT)) OVER ()    AS db_p99,
      MAX(db_ms) OVER ()                                                            AS db_max
    FROM timed
  `.execute(db);

  const row = stats.rows[0];
  console.log(`\nWindow: last ${WINDOW_MIN} min (rows instrumented: ${row?.n ?? 0})`);

  if (!row || row.n === 0) {
    console.log(
      "\nNo instrumented rows yet — either the daemon hasn't written any\n" +
        "since migration 009 was applied, or the monitor isn't running.\n" +
        "Apply the migration and let one sweep complete, then re-run.\n"
    );
    await db.destroy();
    return;
  }

  const fmt = (v: number | null) =>
    v === null ? "  —  " : v >= 1000 ? `${(v / 1000).toFixed(2)}s` : `${Math.round(v)}ms`;

  console.log("\nProbe duration (target / outbound network):");
  console.log(`  p50=${fmt(row.probe_p50)}  p95=${fmt(row.probe_p95)}  p99=${fmt(row.probe_p99)}  max=${fmt(row.probe_max)}`);

  console.log("\nDB write lag (queue + INSERT — derived):");
  console.log(`  p50=${fmt(row.db_p50)}  p95=${fmt(row.db_p95)}  p99=${fmt(row.db_p99)}  max=${fmt(row.db_max)}`);

  // Error-source breakdown — same window. Includes both DOWN rows and
  // UP+soft_404 rows so broken-but-redirecting routes show up alongside
  // genuine failures. We split into two sections so the user can see at
  // a glance which is which.
  console.log("\nDOWN breakdown by error_source:");
  const downBuckets = await sql<{ error_source: string | null; n: number }>`
    SELECT error_source, COUNT_BIG(*) AS n
    FROM dbo.hwm_monitoring_logs WITH (READUNCOMMITTED)
    WHERE checked_at >= DATEADD(MINUTE, -${sql.raw(String(WINDOW_MIN))}, SYSUTCDATETIME())
      AND status = 'DOWN'
      AND probe_started_at IS NOT NULL
    GROUP BY error_source
    ORDER BY n DESC
  `.execute(db);

  if (downBuckets.rows.length === 0) {
    console.log("  (no DOWN rows in window)");
  } else {
    const total = downBuckets.rows.reduce((a, r) => a + Number(r.n), 0);
    for (const b of downBuckets.rows) {
      const pct = ((Number(b.n) / total) * 100).toFixed(1).padStart(5);
      console.log(`  ${String(b.error_source ?? "(none)").padEnd(10)} ${String(b.n).padStart(6)}  (${pct}%)`);
    }
  }

  // Soft-404s — UP rows where the deep link silently redirected to the
  // homepage. Site is alive, route is broken. Reported separately
  // because they don't contribute to DOWN/alert counts but are still
  // actionable (someone deleted a product/category page and forgot to
  // update its sitemap).
  console.log("\nSoft-404s (UP rows where route redirected to homepage):");
  const soft = await sql<{ n: number }>`
    SELECT COUNT_BIG(*) AS n
    FROM dbo.hwm_monitoring_logs WITH (READUNCOMMITTED)
    WHERE checked_at >= DATEADD(MINUTE, -${sql.raw(String(WINDOW_MIN))}, SYSUTCDATETIME())
      AND status = 'UP'
      AND error_source = 'soft_404'
  `.execute(db);
  const softN = Number(soft.rows[0]?.n ?? 0);
  console.log(`  ${softN} row(s) in window`);

  // If there are any, show the top offending sites + a sample route per
  // site so the user knows where to start cleaning up the sitemap.
  if (softN > 0) {
    const offenders = await sql<{
      name: string;
      base_url: string;
      n: number;
      sample_path: string;
    }>`
      SELECT TOP 10
        w.name,
        w.base_url,
        COUNT_BIG(*) AS n,
        MAX(r.path)   AS sample_path
      FROM dbo.hwm_monitoring_logs ml WITH (READUNCOMMITTED)
      JOIN dbo.hwm_websites w WITH (READUNCOMMITTED) ON w.id = ml.website_id
      JOIN dbo.hwm_routes   r WITH (READUNCOMMITTED) ON r.id = ml.route_id
      WHERE ml.checked_at >= DATEADD(MINUTE, -${sql.raw(String(WINDOW_MIN))}, SYSUTCDATETIME())
        AND ml.status = 'UP'
        AND ml.error_source = 'soft_404'
      GROUP BY w.name, w.base_url
      ORDER BY n DESC
    `.execute(db);
    console.log("  top sites with soft-404s:");
    for (const o of offenders.rows) {
      console.log(
        `    ${String(o.n).padStart(4)}  ${o.name.padEnd(28).slice(0, 28)}  e.g. ${o.sample_path}`
      );
    }
  }

  // Verdict heuristic — the whole point of the script. Cheap rule of
  // thumb the user can apply at a glance.
  const dbBad = (row.db_p95 ?? 0) > 1000;
  const probeBad = (row.probe_p95 ?? 0) > 5000;
  console.log("");
  if (dbBad && probeBad) {
    console.log("Verdict: BOTH layers slow — investigate DB locks AND outbound network.");
  } else if (dbBad) {
    console.log("Verdict: DB is the queue. p95 DB write > 1s. Check sys.dm_exec_requests / locks.");
  } else if (probeBad) {
    console.log("Verdict: target sites are slow. p95 probe > 5s. DB is healthy.");
  } else {
    console.log("Verdict: both layers healthy. Any DOWN logs reflect genuine target outages.");
  }

  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
