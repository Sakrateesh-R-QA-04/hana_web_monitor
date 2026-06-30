/**
 * Read-only diagnostic for the scheduler — confirms whether the
 * daemon's listDueJobs() actually returns the configured row.
 *
 * Does NOT modify any data.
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
  const { listScheduledJobs, listDueJobs } = await import(
    "../services/scheduler.js"
  );

  // 1. What does the table actually hold?
  console.log("→ listScheduledJobs():");
  const all = await listScheduledJobs();
  for (const j of all) console.log(" ", j);

  // 2. Server-side NOW vs. next_run_at — comparison sanity check.
  const nowRow = await sql<{
    server_now: string;
    next_run_at: string | null;
    enabled: number;
  }>`
    SELECT
      CONVERT(NVARCHAR(40), SYSUTCDATETIME(), 127) AS server_now,
      CONVERT(NVARCHAR(40), next_run_at, 127)      AS next_run_at,
      CAST(enabled AS INT)                         AS enabled
    FROM dbo.hwm_scheduled_jobs WHERE job_name = 'seo'
  `.execute(db);
  console.log("\n→ Server clock vs scheduled time:");
  console.log(" ", nowRow.rows[0]);

  // 3. Would the daemon pick it up?
  console.log("\n→ listDueJobs() — what the daemon sees:");
  const due = await listDueJobs();
  if (due.length === 0) {
    console.log("  ✗ EMPTY — daemon would not dispatch this job");
  } else {
    for (const j of due) console.log("  ✓", j.job_name, "due");
  }

  // 4. Heartbeat — is the in-process daemon even alive?
  const hb = await db
    .selectFrom("hwm_cron_heartbeats")
    .selectAll()
    .where("name", "=", "monitor")
    .executeTakeFirst();
  console.log("\n→ Cron daemon heartbeat (monitor sweep):");
  if (!hb) {
    console.log("  ✗ NO HEARTBEAT — the daemon has never run on this DB");
  } else {
    const age = (Date.now() - new Date(hb.last_seen_at).getTime()) / 1000;
    console.log(`  ${age < 180 ? "✓ FRESH" : "⚠ STALE"} (${age.toFixed(0)}s ago) — last_seen_at=${hb.last_seen_at}`);
  }

  await db.destroy();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
