/** Smoke `listSeoOverview` against live MSSQL. */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

async function main() {
  const { listSeoOverview } = await import("../services/seoData.js");
  const { db } = await import("../db/index.js");

  const rows = await listSeoOverview();
  console.log(`→ ${rows.length} site(s) returned\n`);
  for (const r of rows.slice(0, 5)) {
    const trend =
      r.previous_score == null || r.score == null
        ? "—"
        : r.score > r.previous_score
          ? `▲ +${r.score - r.previous_score}`
          : r.score < r.previous_score
            ? `▼ ${r.score - r.previous_score}`
            : "→ 0";
    console.log(
      `  ${r.website_name.padEnd(40)} score=${String(r.score ?? "—").padStart(4)} ` +
      `pages=${String(r.pages_scanned ?? "—").padStart(4)} ` +
      `fail=${r.fail_count} warn=${r.warn_count} pass=${r.pass_count} ` +
      `trend=${trend} env=${r.target_environment ?? "—"}`
    );
  }
  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
