/** Smoke renderSeoAuditXlsx against the most recent audit. */
import { config as loadDotenv } from "dotenv";
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

async function main() {
  const { db } = await import("../db/index.js");
  const { getAuditById, getIssuesForAudit } = await import(
    "../services/seo.js"
  );
  const { renderSeoAuditXlsx } = await import("../services/seoXlsx.js");

  const recent = await db
    .selectFrom("hwm_seo_audits")
    .selectAll()
    .where("status", "=", "done")
    .orderBy("started_at", "desc")
    .executeTakeFirst();
  if (!recent) {
    console.log("No completed audits found.");
    process.exit(0);
  }

  const website = await db
    .selectFrom("hwm_websites")
    .selectAll()
    .where("id", "=", recent.website_id)
    .executeTakeFirstOrThrow();

  const routes = await db
    .selectFrom("hwm_routes")
    .select(["id", "path"])
    .where("website_id", "=", recent.website_id)
    .execute();

  const audit = await getAuditById(recent.id);
  const issues = await getIssuesForAudit(recent.id);
  console.log(
    `Audit ${recent.id.slice(0, 8)}… for ${website.name} — ${issues.length} issues, ${routes.length} routes`
  );

  // Render both: full and fail-warn filtered
  const fullBuf = await renderSeoAuditXlsx({
    website: website as never,
    audit: audit as never,
    issues,
    routes,
    includedSeverities: null,
  });
  writeFileSync("./scripts/_out_seo-full.xlsx", fullBuf);
  console.log(`  full     → ${fullBuf.length} bytes (/tmp/seo-full.xlsx)`);

  const filtered = issues.filter(
    (i) => i.severity === "fail" || i.severity === "warn"
  );
  const filtBuf = await renderSeoAuditXlsx({
    website: website as never,
    audit: audit as never,
    issues: filtered,
    routes,
    includedSeverities: ["fail", "warn"],
  });
  writeFileSync("./scripts/_out_seo-fail-warn.xlsx", filtBuf);
  console.log(
    `  fail+warn → ${filtBuf.length} bytes (/tmp/seo-fail-warn.xlsx, ${filtered.length} issues)`
  );

  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
