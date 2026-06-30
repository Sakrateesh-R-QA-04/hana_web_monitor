/**
 * Find the routes that most-recently triggered the immediate-down
 * Slack hook (4xx/5xx probes in the last ~5 minutes) and, for each,
 * do a live manual-redirect probe + body scan for meta-refresh / JS
 * client-side redirects. Helps explain "Slack says these are down but
 * they work fine in my browser".
 */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { sql } from "kysely";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

interface RouteRow {
  route_id: string;
  full_url: string;
  website_name: string;
  status_code: number;
  error_message: string | null;
  checked_at: string;
}

async function inspect(url: string): Promise<void> {
  let current = url;
  for (let hop = 0; hop < 6; hop++) {
    try {
      const res = await fetch(current, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
        headers: { "user-agent": "MonitoringSystemBot/1.0 (+inspect)" },
        cache: "no-store",
      });
      const loc = res.headers.get("location");
      console.log(`    ${hop}. ${current} → HTTP ${res.status}${loc ? ` Location: ${loc}` : ""}`);
      if (res.status >= 300 && res.status < 400 && loc) {
        current = new URL(loc, current).toString();
        continue;
      }
      // Terminal — scan body for client-side redirect.
      let body: string;
      try {
        body = await res.text();
      } catch {
        console.log("    (body read failed)");
        return;
      }
      const head = body.slice(0, 8192);
      const metaMatch = head.match(
        /<meta[^>]+http-equiv\s*=\s*["']?refresh["']?[^>]*content\s*=\s*["']([^"']+)["']/i
      );
      const jsMatch = head.match(
        /(window\.location|location\.href|location\.replace|document\.location)\s*[=(]\s*['"]([^'"]+)['"]/i
      );
      if (metaMatch) {
        console.log(`    META REFRESH: ${metaMatch[0]}`);
      }
      if (jsMatch) {
        console.log(`    JS REDIRECT:  ${jsMatch[0]}`);
      }
      if (!metaMatch && !jsMatch) {
        console.log(`    No client-side redirect markers in first 8K of body.`);
      }
      if (res.status >= 400 && (metaMatch || jsMatch)) {
        console.log(
          `    ⚠ HTTP ${res.status} + client-side redirect — browser would visually look fine, our probe correctly sees the underlying error.`
        );
      }
      return;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.log(`    ${hop}. ${current} → fetch error: ${msg}`);
      return;
    }
  }
}

async function main() {
  const { db } = await import("../db/index.js");

  // Find every route that probed 4xx/5xx in the last 10 minutes.
  const rows = await sql<RouteRow>`
    SELECT TOP 10
      ml.route_id,
      w.name + r.path AS placeholder,
      w.base_url + r.path AS full_url,
      w.name AS website_name,
      ml.status_code,
      ml.error_message,
      CONVERT(NVARCHAR(30), ml.checked_at, 127) AS checked_at
    FROM dbo.hwm_monitoring_logs ml WITH (READUNCOMMITTED)
    JOIN dbo.hwm_routes   r WITH (READUNCOMMITTED) ON r.id = ml.route_id
    JOIN dbo.hwm_websites w WITH (READUNCOMMITTED) ON w.id = ml.website_id
    WHERE ml.checked_at >= DATEADD(MINUTE, -10, SYSUTCDATETIME())
      AND ml.status_code BETWEEN 400 AND 599
    ORDER BY ml.checked_at DESC
  `.execute(db);

  if (rows.rows.length === 0) {
    console.log("\nNo 4xx/5xx probes in the last 10 minutes.");
    await db.destroy();
    return;
  }

  console.log(
    `\n=== ${rows.rows.length} recent 4xx/5xx probe(s) — inspecting each live ===\n`
  );

  for (const r of rows.rows) {
    console.log(
      `► ${r.website_name}  HTTP ${r.status_code}  at ${r.checked_at}`
    );
    console.log(`  URL: ${r.full_url}`);
    console.log(`  recorded error: ${r.error_message ?? "(none)"}`);
    await inspect(r.full_url);
    console.log("");
  }

  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
