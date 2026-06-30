/**
 * One-shot: bump dbo.hwm_scheduled_jobs.seo from daily to hourly so the new
 * batched runner (services/schedulerRunner.ts:runSeoForAllSites) gets
 * dispatched often enough to actually cover all 368 sites per day.
 *
 * Default interval 60 min × default SEO_AUDITS_PER_TICK 20 = 480
 * audits/day = comfortable margin over the ~368 active sites.
 *
 * Re-run is safe; the UPDATE is idempotent.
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

  const before = await db
    .selectFrom("hwm_scheduled_jobs")
    .select(["job_name", "enabled", "interval_minutes", "next_run_at"])
    .where("job_name", "=", "seo")
    .executeTakeFirst();
  console.log("before:", before);

  // Bump to 60-min cadence and bring next_run_at forward so the new
  // schedule kicks in immediately rather than waiting 24h.
  const next = new Date(Date.now() + 60_000).toISOString(); // ~1 min from now
  await db
    .updateTable("hwm_scheduled_jobs")
    .set({
      interval_minutes: 60,
      next_run_at: next,
    })
    .where("job_name", "=", "seo")
    .execute();

  const after = await db
    .selectFrom("hwm_scheduled_jobs")
    .select(["job_name", "enabled", "interval_minutes", "next_run_at"])
    .where("job_name", "=", "seo")
    .executeTakeFirst();
  console.log("after: ", after);

  await db.destroy();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
