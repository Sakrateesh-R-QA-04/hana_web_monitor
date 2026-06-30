/**
 * Deep diagnostic for a single route — answers "why is this DOWN?"
 *
 *   1. Last 10 monitoring_logs entries (status, code, error, source).
 *   2. Live manual-redirect chain: every Location hop, terminal code,
 *      and what host/path the redirect chain ends on.
 *
 * Use:
 *   npx tsx scripts/debug-route.ts "<route_id>"
 *   npx tsx scripts/debug-route.ts "<full_url>"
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
  const arg = process.argv[2];
  if (!arg) {
    console.error('Usage: tsx scripts/debug-route.ts "<route_id or full URL>"');
    process.exit(1);
  }

  const { db } = await import("../db/index.js");

  // Resolve to a route_id + full URL.
  let routeId: string | null = null;
  let fullUrl: string | null = null;
  let baseUrl: string | null = null;
  if (arg.match(/^[0-9A-Fa-f-]{36}$/)) {
    routeId = arg;
    const row = await sql<{
      base_url: string;
      path: string;
    }>`
      SELECT w.base_url, r.path
      FROM dbo.hwm_routes r WITH (READUNCOMMITTED)
      JOIN dbo.hwm_websites w WITH (READUNCOMMITTED) ON w.id = r.website_id
      WHERE r.id = ${routeId}
    `.execute(db);
    if (row.rows.length === 0) {
      console.error("Route not found.");
      process.exit(1);
    }
    baseUrl = row.rows[0].base_url;
    fullUrl = new URL(row.rows[0].path, baseUrl).toString();
  } else {
    // Treat arg as URL — find the matching route.
    fullUrl = arg;
    const u = new URL(arg);
    const row = await sql<{
      route_id: string;
      base_url: string;
    }>`
      SELECT r.id AS route_id, w.base_url
      FROM dbo.hwm_routes r WITH (READUNCOMMITTED)
      JOIN dbo.hwm_websites w WITH (READUNCOMMITTED) ON w.id = r.website_id
      WHERE r.path = ${u.pathname + u.search}
        AND w.base_url LIKE '%' + ${u.host} + '%'
    `.execute(db);
    if (row.rows.length === 0) {
      console.error("Route not found for that URL.");
      process.exit(1);
    }
    routeId = row.rows[0].route_id;
    baseUrl = row.rows[0].base_url;
  }

  console.log(`\n=== Route: ${fullUrl} ===`);
  console.log(`  base_url stored as: ${baseUrl}`);
  console.log(`  route_id:           ${routeId}`);

  // 1. Last 10 monitoring_logs entries.
  console.log(`\n=== Last 10 probe results ===`);
  const logs = await sql<{
    checked_at: string;
    status: string;
    status_code: number | null;
    response_ms: number | null;
    error_message: string | null;
    error_source: string | null;
  }>`
    SELECT TOP 10
      checked_at, status, status_code, response_ms, error_message, error_source
    FROM dbo.hwm_monitoring_logs WITH (READUNCOMMITTED)
    WHERE route_id = ${routeId}
    ORDER BY checked_at DESC
  `.execute(db);
  for (const l of logs.rows) {
    console.log(
      `  ${l.checked_at}  ${l.status.padEnd(4)} code=${String(l.status_code ?? "—").padStart(3)} ms=${String(l.response_ms ?? "—").padStart(5)} src=${(l.error_source ?? "—").padEnd(10)} ${l.error_message ?? ""}`
    );
  }

  // 2. Live manual-redirect chain.
  console.log(`\n=== Live manual-redirect chain ===`);
  let current = fullUrl!;
  const visited = new Set<string>();
  for (let hop = 0; hop < 10; hop++) {
    if (visited.has(current)) {
      console.log(`  ↺ redirect loop on ${current}`);
      break;
    }
    visited.add(current);
    let res: Response;
    try {
      res = await fetch(current, {
        method: "GET",
        redirect: "manual",
        headers: { "user-agent": "MonitoringSystemBot/1.0 (+debug-route)" },
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      console.log(`  ${hop}. ${current}`);
      console.log(`      ✗ fetch error: ${e instanceof Error ? `${e.name}: ${e.message}` : e}`);
      break;
    }
    const loc = res.headers.get("location");
    console.log(`  ${hop}. ${current}  →  ${res.status}${loc ? ` Location: ${loc}` : ""}`);
    if (res.status >= 300 && res.status < 400 && loc) {
      try {
        current = new URL(loc, current).toString();
      } catch {
        console.log("      ✗ malformed Location header");
        break;
      }
    } else {
      console.log(`  Final: ${res.status} at ${current}`);
      // Check soft-404 condition explicitly:
      try {
        const final = new URL(current);
        const base = new URL(baseUrl!);
        const stripSlash = (p: string) => p.replace(/\/+$/, "") || "/";
        const sameHost = final.host === base.host;
        const finalPath = stripSlash(final.pathname);
        const basePath = stripSlash(base.pathname);
        const target = new URL(fullUrl!);
        const targetPath = stripSlash(target.pathname);
        const isSoft404 =
          sameHost && finalPath === basePath && targetPath !== finalPath;
        console.log(`  isHomepageRedirect check:`);
        console.log(`    final host = ${final.host}, base host = ${base.host}, match? ${sameHost}`);
        console.log(`    final path = "${finalPath}", base path = "${basePath}", match? ${finalPath === basePath}`);
        console.log(`    target path = "${targetPath}", deeper than base? ${targetPath !== finalPath}`);
        console.log(`    → soft_404 classification: ${isSoft404 ? "YES" : "NO"}`);
        if (!isSoft404 && res.status < 400) {
          if (!sameHost) {
            console.log("    REASON: final host differs from base host (www / canonicalization mismatch).");
          } else if (finalPath !== basePath) {
            console.log("    REASON: final path isn't the homepage path (lands somewhere else).");
          }
        }
      } catch {
        /* ignore */
      }
      break;
    }
  }

  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
