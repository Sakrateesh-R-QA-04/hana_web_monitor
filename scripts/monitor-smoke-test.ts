/**
 * Smoke test: invoke runMonitoringSweep through the MSSQL backend.
 *
 * Run with:
 *   USE_MSSQL=1 npm run monitor:smoke
 *
 * What it does:
 *   1. Sets USE_MSSQL=1 in process.env so the barrel selects the
 *      MSSQL impl.
 *   2. Calls runMonitoringSweep with a fake Supabase client (the impl
 *      ignores it and uses Kysely's `db` instead).
 *   3. Prints the resulting check count.
 *
 * Useful for validating the daemon's monitor path on MSSQL without
 * actually starting the cron daemon.
 *
 * NOTE: this WILL hit live websites and write rows to MSSQL's
 * monitoring_logs / routes / alerts tables. Don't run against a
 * production instance unless you mean it.
 */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}
// Force the MSSQL backend regardless of what's in .env.local. The
// `pickImpl` helper reads USE_MSSQL once at module load, so the env
// var must be set before any service module is imported.
process.env.USE_MSSQL = "1";

async function main() {
  const { runMonitoringSweep } = await import("../services/monitor.js");
  const { closeDb } = await import("../db/index.js");

  console.log("→ Running monitor sweep against MSSQL…\n");
  const t0 = Date.now();

  // Fake Supabase client — the MSSQL impl ignores this argument.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const result = await runMonitoringSweep(undefined as any);
  const elapsed = Date.now() - t0;

  console.log(
    `\n✓ sweep completed: checked ${result.checked} routes in ${elapsed}ms`
  );

  await closeDb();
}

main().catch((e) => {
  console.error("\n✗ Monitor smoke test failed:", e);
  process.exit(1);
});
