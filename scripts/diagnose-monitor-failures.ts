/**
 * Diagnose why the monitor is reporting all routes DOWN after a bulk
 * import. Buckets recent failures by error category and shows the
 * top hostnames + per-site DOWN-rate so we can tell whether the
 * issue is genuinely-bad URLs, outbound-network saturation, or
 * timeout pressure.
 *
 *   npx tsx scripts/diagnose-monitor-failures.ts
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

  // 1. Site + route counts
  const totals = await sql<{ websites: number; routes: number; active_routes: number }>`
    SELECT
      (SELECT COUNT(*) FROM dbo.hwm_websites WHERE is_active = 1)              AS websites,
      (SELECT COUNT(*) FROM dbo.hwm_routes)                                    AS routes,
      (SELECT COUNT(*) FROM dbo.hwm_routes WHERE is_active = 1)                AS active_routes
  `.execute(db);
  const t = totals.rows[0];
  console.log(`Fleet — ${t.websites} active sites · ${t.active_routes}/${t.routes} active routes`);
  console.log("");

  // 2. Bucket recent DOWN logs by error class
  console.log("Last-15-min DOWN logs by failure type:");
  const buckets = await sql<{ bucket: string; n: number }>`
    SELECT
      CASE
        WHEN error_message LIKE '%Timeout%'              THEN 'Timeout'
        WHEN error_message LIKE '%ENOTFOUND%'            THEN 'DNS (ENOTFOUND)'
        WHEN error_message LIKE '%EAI_AGAIN%'            THEN 'DNS (EAI_AGAIN)'
        WHEN error_message LIKE '%ECONNREFUSED%'         THEN 'Connection refused'
        WHEN error_message LIKE '%ECONNRESET%'           THEN 'Connection reset'
        WHEN error_message LIKE '%ETIMEDOUT%'            THEN 'TCP timeout'
        WHEN error_message LIKE '%CERT%'
          OR error_message LIKE '%self-signed%'
          OR error_message LIKE '%UNABLE_TO_VERIFY%'     THEN 'TLS / cert'
        WHEN error_message LIKE '%HTTP 4%'               THEN 'HTTP 4xx (client)'
        WHEN error_message LIKE '%HTTP 5%'               THEN 'HTTP 5xx (server)'
        WHEN error_message LIKE '%fetch failed%'         THEN 'fetch failed (generic)'
        WHEN error_message IS NULL                       THEN '(no message)'
        ELSE 'Other'
      END                                                AS bucket,
      COUNT_BIG(*)                                       AS n
    FROM dbo.hwm_monitoring_logs
    WHERE checked_at >= DATEADD(MINUTE, -15, SYSUTCDATETIME())
      AND status = 'DOWN'
    GROUP BY
      CASE
        WHEN error_message LIKE '%Timeout%'              THEN 'Timeout'
        WHEN error_message LIKE '%ENOTFOUND%'            THEN 'DNS (ENOTFOUND)'
        WHEN error_message LIKE '%EAI_AGAIN%'            THEN 'DNS (EAI_AGAIN)'
        WHEN error_message LIKE '%ECONNREFUSED%'         THEN 'Connection refused'
        WHEN error_message LIKE '%ECONNRESET%'           THEN 'Connection reset'
        WHEN error_message LIKE '%ETIMEDOUT%'            THEN 'TCP timeout'
        WHEN error_message LIKE '%CERT%'
          OR error_message LIKE '%self-signed%'
          OR error_message LIKE '%UNABLE_TO_VERIFY%'     THEN 'TLS / cert'
        WHEN error_message LIKE '%HTTP 4%'               THEN 'HTTP 4xx (client)'
        WHEN error_message LIKE '%HTTP 5%'               THEN 'HTTP 5xx (server)'
        WHEN error_message LIKE '%fetch failed%'         THEN 'fetch failed (generic)'
        WHEN error_message IS NULL                       THEN '(no message)'
        ELSE 'Other'
      END
    ORDER BY n DESC
  `.execute(db);
  const totalDown = buckets.rows.reduce((acc, r) => acc + Number(r.n), 0);
  if (totalDown === 0) {
    console.log("  (no DOWN logs in last 15 minutes)");
  } else {
    for (const b of buckets.rows) {
      const pct = ((Number(b.n) / totalDown) * 100).toFixed(1).padStart(5);
      console.log(`  ${b.bucket.padEnd(24)} ${String(b.n).padStart(6)}  (${pct}%)`);
    }
  }
  console.log(`  ${"".padEnd(24)} ${"------"}`);
  console.log(`  ${"Total DOWN logs".padEnd(24)} ${String(totalDown).padStart(6)}`);
  console.log("");

  // 3. Per-site DOWN-rate ranked worst-first
  console.log("Per-site DOWN-rate (last 15 min, worst first, top 20):");
  const persite = await sql<{
    name: string;
    base_url: string;
    total: number;
    down: number;
    rate: number;
  }>`
    SELECT TOP 20
      w.name      AS name,
      w.base_url  AS base_url,
      COUNT(*)    AS total,
      SUM(CASE WHEN ml.status = 'DOWN' THEN 1 ELSE 0 END) AS down,
      CAST(SUM(CASE WHEN ml.status = 'DOWN' THEN 1.0 ELSE 0.0 END) * 100.0 / NULLIF(COUNT(*), 0) AS DECIMAL(5,1)) AS rate
    FROM dbo.hwm_websites w
    JOIN dbo.hwm_monitoring_logs ml ON ml.website_id = w.id
    WHERE ml.checked_at >= DATEADD(MINUTE, -15, SYSUTCDATETIME())
    GROUP BY w.id, w.name, w.base_url
    HAVING COUNT(*) >= 3
    ORDER BY rate DESC, down DESC
  `.execute(db);
  for (const r of persite.rows) {
    console.log(
      `  ${r.name.padEnd(28).slice(0, 28)}  ${String(r.down).padStart(4)}/${String(r.total).padEnd(4)} DOWN  (${String(r.rate).padStart(5)}%)  ${r.base_url.slice(0, 50)}`
    );
  }
  console.log("");

  // 4. Sample DOWN error messages
  console.log("Sample raw error messages (last 30 min, 10 distinct):");
  const samples = await sql<{ error_message: string; n: number }>`
    SELECT TOP 10
      error_message,
      COUNT_BIG(*) AS n
    FROM dbo.hwm_monitoring_logs
    WHERE checked_at >= DATEADD(MINUTE, -30, SYSUTCDATETIME())
      AND status = 'DOWN'
      AND error_message IS NOT NULL
    GROUP BY error_message
    ORDER BY n DESC
  `.execute(db);
  for (const r of samples.rows) {
    const msg = (r.error_message ?? "").slice(0, 100);
    console.log(`  [${String(r.n).padStart(5)}]  ${msg}`);
  }
  console.log("");

  // 5. How many sites were created recently?
  const newSites = await sql<{ n: number }>`
    SELECT COUNT_BIG(*) AS n
    FROM dbo.hwm_websites
    WHERE created_at >= DATEADD(HOUR, -24, SYSUTCDATETIME())
  `.execute(db);
  console.log(
    `Sites created in last 24h: ${newSites.rows[0].n}  (a big bulk import here is the smoking gun)`
  );

  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
