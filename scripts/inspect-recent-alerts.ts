/**
 * Show what KIND of failures the recent UP→DOWN transitions were.
 * Tells us whether the immediate-Slack hook should have fired.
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

  // For each DOWN alert in the last 3 hours, find the monitoring_log
  // row that triggered it (the latest log for the route before/at the
  // alert's created_at) and show the status_code + error_source.
  const rows = await sql<{
    created_at: string;
    website_name: string;
    route_path: string;
    message: string | null;
    status_code: number | null;
    error_source: string | null;
    error_message: string | null;
  }>`
    SELECT
      a.created_at,
      w.name AS website_name,
      r.path AS route_path,
      a.message,
      ml.status_code,
      ml.error_source,
      ml.error_message
    FROM dbo.hwm_alerts a WITH (READUNCOMMITTED)
    JOIN dbo.hwm_routes r WITH (READUNCOMMITTED) ON r.id = a.route_id
    JOIN dbo.hwm_websites w WITH (READUNCOMMITTED) ON w.id = r.website_id
    OUTER APPLY (
      SELECT TOP 1 status_code, error_source, error_message
      FROM dbo.hwm_monitoring_logs WITH (READUNCOMMITTED)
      WHERE route_id = a.route_id
        AND checked_at <= DATEADD(MINUTE, 1, a.created_at)
      ORDER BY checked_at DESC
    ) ml
    WHERE a.type = 'DOWN'
      AND a.created_at >= DATEADD(HOUR, -3, SYSUTCDATETIME())
    ORDER BY a.created_at DESC
  `.execute(db);

  console.log(`\n=== Recent UP→DOWN transition alerts (last 3h) — ${rows.rows.length} rows ===`);
  console.log(
    `  ${"when".padEnd(20)}  ${"site".padEnd(28)}  ${"code".padStart(4)}  ${"src".padEnd(10)}  message`
  );
  let httpErrors = 0;
  let networkErrors = 0;
  for (const r of rows.rows) {
    const when = r.created_at.slice(11, 19);
    const isHttp =
      r.status_code != null && r.status_code >= 400 && r.status_code <= 599;
    if (isHttp) httpErrors++;
    else networkErrors++;
    console.log(
      `  ${when.padEnd(20)}  ${r.website_name.padEnd(28).slice(0, 28)}  ${String(r.status_code ?? "—").padStart(4)}  ${(r.error_source ?? "—").padEnd(10)}  ${(r.error_message ?? r.message ?? "").slice(0, 80)}`
    );
  }
  console.log(
    `\n  ${httpErrors} transitions had HTTP 4xx/5xx → should have triggered Slack`
  );
  console.log(
    `  ${networkErrors} transitions were network/timeout/DNS → correctly skipped Slack`
  );

  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
