/**
 * Force the scheduler to run RIGHT NOW for testing — re-enables 'seo'
 * with intervalDays=1 (or whatever you set), then calls the runner
 * inline so we see any error live.
 *
 *   npx tsx scripts/scheduler-fire-now.ts
 *
 * After this script runs, the job remains enabled. Disable from the
 * /dashboard/scheduler page if you want it idle again.
 */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

async function main() {
  const { db } = await import("../db/index.js");
  const {
    upsertScheduledJob,
    listDueJobs,
    markJobRun,
    getScheduledJob,
  } = await import("../services/scheduler.js");
  const { runScheduledJob } = await import("../services/schedulerRunner.js");

  console.log("→ Forcing seo.next_run_at=NOW (and enabled=true)…");
  // Direct UPDATE rather than upsertScheduledJob — the helper preserves
  // an existing next_run_at when already enabled, which is the right
  // production behaviour but the wrong one for this manual test.
  const { sql } = await import("kysely");
  await db
    .updateTable("hwm_scheduled_jobs")
    .set({
      enabled: true,
      next_run_at: sql`SYSUTCDATETIME()` as never,
      updated_at: sql`SYSUTCDATETIME()` as never,
    })
    .where("job_name", "=", "seo")
    .execute();
  console.log("  current row:", await getScheduledJob("seo"));
  // Keep the helpers referenced so this file still type-checks if we
  // ever simplify the manual override above.
  void upsertScheduledJob;

  console.log("\n→ listDueJobs():");
  const due = await listDueJobs();
  if (due.length === 0) {
    console.error("  ✗ EMPTY — would not dispatch. Bug in listDueJobs.");
    await db.destroy();
    process.exit(2);
  }
  console.log(`  ✓ ${due.length} due:`, due.map((j) => j.job_name));

  for (const job of due) {
    console.log(`\n→ Dispatching '${job.job_name}'…`);
    const t0 = Date.now();
    try {
      const result = await runScheduledJob(job.job_name);
      const elapsedMs = Date.now() - t0;
      console.log(
        `  ✓ '${job.job_name}' ${result.status} in ${elapsedMs}ms`
      );
      console.log(`    summary: ${result.summary}`);
      await markJobRun({
        jobName: job.job_name,
        status: result.status,
        summary: result.summary,
      });
    } catch (e) {
      console.error(`  ✗ '${job.job_name}' threw:`, e);
      await markJobRun({
        jobName: job.job_name,
        status: "failed",
        summary: (e as Error).message ?? "Unknown",
      });
    }
  }

  console.log("\n→ After:");
  console.log(await getScheduledJob("seo"));

  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
