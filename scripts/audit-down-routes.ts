/**
 * One-shot audit: of all routes currently flagged last_status='DOWN',
 * how many are GENUINELY still down right now?
 *
 * Re-probes every DOWN route fresh and buckets the result:
 *
 *   1. STILL DOWN     — re-probe also failed (target/timeout/dns/etc.)
 *                       The original verdict was correct.
 *   2. SOFT-404       — re-probe returned 200 OK after redirecting to
 *                       the site's homepage. Site is alive, route is
 *                       broken (was undetectable before migration 009).
 *   3. FALSE POSITIVE — re-probe returned a clean 200 OK on the deep
 *                       link. The previous DOWN was probably a
 *                       transient timeout during a noisy sweep. The
 *                       next monitor cycle will flip it back to UP.
 *
 * Read-only — no DB writes. Use the result to:
 *   * Confirm dashboards/alerts you're sending are accurate, AND
 *   * Eyeball whether the system has a structural false-positive
 *     problem (e.g. one bad host dragging dozens of sites along).
 *
 * Usage:
 *   npx tsx scripts/audit-down-routes.ts            # full audit
 *   npx tsx scripts/audit-down-routes.ts --limit=200   # quick spot-check
 *
 * Tunables (env):
 *   AUDIT_CONCURRENCY  — global outbound concurrency (default 40).
 *                        Lower than the live monitor's 60 to avoid
 *                        contending with it.
 *   AUDIT_TIMEOUT_MS   — per-probe timeout (default 15000). We use
 *                        the healthy window deliberately — we want
 *                        slow-but-up sites to have a fair chance.
 */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

const CONCURRENCY = Math.max(
  5,
  Number(process.env.AUDIT_CONCURRENCY) || 40
);
const TIMEOUT_MS = Math.max(
  3_000,
  Number(process.env.AUDIT_TIMEOUT_MS) || 15_000
);

function parseArgs(): { limit: number | null } {
  let limit: number | null = null;
  for (const a of process.argv.slice(2)) {
    const m = a.match(/^--limit=(\d+)$/);
    if (m) limit = Number(m[1]);
  }
  return { limit };
}

function fullUrl(base: string, path: string): string {
  try {
    return new URL(path, base).toString();
  } catch {
    return base.replace(/\/+$/, "") + (path.startsWith("/") ? path : `/${path}`);
  }
}

// Inlined to keep the script self-contained — matches the production
// logic in services/monitor.mssql.ts::isHomepageRedirect exactly.
function isHomepageRedirect(
  target: string,
  finalUrl: string | null,
  baseUrl: string
): boolean {
  if (!finalUrl) return false;
  try {
    const t = new URL(target);
    const f = new URL(finalUrl);
    const b = new URL(baseUrl);
    const strip = (p: string) => p.replace(/\/+$/, "") || "/";
    return (
      f.host === b.host && strip(f.pathname) === strip(b.pathname) && strip(t.pathname) !== strip(f.pathname)
    );
  } catch {
    return false;
  }
}

type Verdict = "still_down" | "soft_404" | "false_positive";

interface AuditRow {
  route_id: string;
  path: string;
  website_id: string;
  base_url: string;
  website_name: string;
}

interface AuditResult {
  row: AuditRow;
  verdict: Verdict;
  status: "UP" | "DOWN";
  statusCode: number | null;
  errorSource: string | null;
  errorMessage: string | null;
  responseMs: number | null;
}

async function main() {
  const args = parseArgs();
  const { db } = await import("../db/index.js");
  const { pingUrl } = await import("../services/monitor.supabase.js");

  // Fetch the DOWN inventory — join websites so each probe has the
  // base_url it needs for soft-404 detection.
  let q = db
    .selectFrom("hwm_routes as r")
    .innerJoin("hwm_websites as w", "w.id", "r.website_id")
    .where("r.is_active", "=", true)
    .where("r.last_status", "=", "DOWN")
    .where("w.is_active", "=", true)
    .select([
      "r.id as route_id",
      "r.path as path",
      "r.website_id as website_id",
      "w.base_url as base_url",
      "w.name as website_name",
    ])
    .orderBy("w.name", "asc")
    .orderBy("r.path", "asc");

  const rows = (args.limit !== null
    ? await q.offset(0).fetch(args.limit).execute()
    : await q.execute()) as AuditRow[];

  console.log(
    `\nAuditing ${rows.length} currently-DOWN active routes ` +
      `(concurrency=${CONCURRENCY}, per-probe timeout=${TIMEOUT_MS}ms)…\n`
  );

  // Bounded fan-out using the same worker-pool pattern as the monitor.
  const results: AuditResult[] = [];
  let i = 0;
  let done = 0;
  const sweepStart = Date.now();
  let lastLog = sweepStart;

  async function worker() {
    while (i < rows.length) {
      const idx = i++;
      const row = rows[idx];
      const target = fullUrl(row.base_url, row.path);
      try {
        const result = await pingUrl(target, TIMEOUT_MS);
        let verdict: Verdict;
        if (result.status === "DOWN") {
          verdict = "still_down";
        } else if (isHomepageRedirect(target, result.finalUrl, row.base_url)) {
          verdict = "soft_404";
        } else {
          verdict = "false_positive";
        }
        results.push({
          row,
          verdict,
          status: result.status,
          statusCode: result.statusCode,
          errorSource: verdict === "soft_404" ? "soft_404" : result.errorSource,
          errorMessage: result.errorMessage,
          responseMs: result.responseMs,
        });
      } catch (e) {
        // Shouldn't happen — pingUrl catches its own errors — but be
        // defensive so one bad URL doesn't sink the audit.
        results.push({
          row,
          verdict: "still_down",
          status: "DOWN",
          statusCode: null,
          errorSource: "client",
          errorMessage: e instanceof Error ? e.message : String(e),
          responseMs: null,
        });
      }
      done++;
      const now = Date.now();
      if (now - lastLog > 5_000) {
        const pct = ((done / rows.length) * 100).toFixed(0);
        const rate = (done / ((now - sweepStart) / 1000)).toFixed(1);
        console.log(`  …${done}/${rows.length} (${pct}%) at ${rate} probes/s`);
        lastLog = now;
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  const elapsedSec = ((Date.now() - sweepStart) / 1000).toFixed(1);
  console.log(`\nFinished in ${elapsedSec}s.\n`);

  // ── Report ──
  const buckets = {
    still_down: results.filter((r) => r.verdict === "still_down"),
    soft_404: results.filter((r) => r.verdict === "soft_404"),
    false_positive: results.filter((r) => r.verdict === "false_positive"),
  };

  const total = results.length;
  const pct = (n: number) => ((n / total) * 100).toFixed(1).padStart(5);

  console.log("=== Verdict summary ===");
  console.log(`  STILL DOWN       ${String(buckets.still_down.length).padStart(5)}  (${pct(buckets.still_down.length)}%)  ← real failures`);
  console.log(`  SOFT-404         ${String(buckets.soft_404.length).padStart(5)}  (${pct(buckets.soft_404.length)}%)  ← site alive, route broken`);
  console.log(`  FALSE POSITIVE   ${String(buckets.false_positive.length).padStart(5)}  (${pct(buckets.false_positive.length)}%)  ← responds UP now`);
  console.log(`  ${"".padEnd(15)}  ${"".padStart(5, "-")}`);
  console.log(`  total            ${String(total).padStart(5)}`);

  // Still-down breakdown by error_source — what kind of failures dominate.
  if (buckets.still_down.length > 0) {
    console.log("\n=== Still-DOWN by error_source ===");
    const bySource = new Map<string, number>();
    for (const r of buckets.still_down) {
      const key = r.errorSource ?? "(none)";
      bySource.set(key, (bySource.get(key) ?? 0) + 1);
    }
    for (const [src, n] of [...bySource.entries()].sort((a, b) => b[1] - a[1])) {
      console.log(`  ${src.padEnd(12)} ${String(n).padStart(5)}  (${pct(n)}%)`);
    }
  }

  // Per-site bucket counts — useful when one bad site dominates a bucket.
  function topSites(rs: AuditResult[], n: number) {
    const m = new Map<string, number>();
    for (const r of rs) m.set(r.row.website_name, (m.get(r.row.website_name) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
  }

  if (buckets.soft_404.length > 0) {
    console.log("\n=== Top sites with SOFT-404 routes (broken deep links) ===");
    for (const [site, n] of topSites(buckets.soft_404, 10)) {
      console.log(`  ${String(n).padStart(4)}  ${site}`);
    }
  }

  if (buckets.false_positive.length > 0) {
    console.log("\n=== Top sites with FALSE-POSITIVE DOWN flags ===");
    console.log("(these will self-correct on the next monitor sweep that checks them)");
    for (const [site, n] of topSites(buckets.false_positive, 10)) {
      console.log(`  ${String(n).padStart(4)}  ${site}`);
    }

    console.log("\n=== Sample false positives (first 10) ===");
    for (const r of buckets.false_positive.slice(0, 10)) {
      console.log(
        `  ${r.row.website_name.padEnd(28).slice(0, 28)}  ${r.row.path.padEnd(48).slice(0, 48)}  ${r.statusCode ?? ""} (${r.responseMs}ms)`
      );
    }
  }

  console.log("");
  const fpPct = (buckets.false_positive.length / Math.max(1, total)) * 100;
  if (fpPct > 25) {
    console.log(
      `Verdict: high false-positive rate (${fpPct.toFixed(1)}%) — the monitor is flagging too aggressively.`
    );
    console.log("Consider raising MONITOR_TIMEOUT_DOWN_MS or the alert_threshold per site.");
  } else if (buckets.soft_404.length > buckets.still_down.length) {
    console.log("Verdict: more soft-404s than real DOWNs — the bigger problem is broken deep links, not outages.");
  } else if (buckets.still_down.length === total) {
    console.log("Verdict: every DOWN is real. Dashboards/alerts are accurate.");
  } else {
    console.log("Verdict: mixed but mostly real DOWNs. Next monitor sweep will reclassify the false positives.");
  }

  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
