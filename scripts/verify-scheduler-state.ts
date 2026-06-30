/** Show current scheduled_jobs rows. */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

async function main() {
  const { db } = await import("../db/index.js");
  const rows = await db.selectFrom("hwm_scheduled_jobs").selectAll().execute();

  if (rows.length === 0) {
    console.log("No scheduled_jobs rows.");
  } else {
    console.log(`${rows.length} scheduled job(s):\n`);
    for (const r of rows) {
      const m = r.interval_minutes as number;
      const human =
        m < 60 ? `${m}m` : m < 1440 ? `${m / 60}h` : `${m / 1440}d`;
      console.log(
        `  ${String(r.job_name).padEnd(10)} enabled=${r.enabled ? "✓" : "○"}  every ${human}  next=${r.next_run_at ?? "—"}  last=${r.last_run_at ?? "—"}`
      );
    }
  }
  await db.destroy();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
