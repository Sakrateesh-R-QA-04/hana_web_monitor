/** Render the same filtered SEO PDF and report the actual page count. */
import { config as loadDotenv } from "dotenv";
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

/**
 * Cheap page-count: PDFs end each page with `endobj` after a stream
 * containing `/Type /Page`. We don't ship a PDF parser — counting
 * the `/Type /Page` markers in the binary is correct for this format.
 */
function countPages(buf: Buffer): number {
  let count = 0;
  const text = buf.toString("latin1");
  // Match `/Type /Page` but NOT `/Type /Pages` (the catalog).
  const re = /\/Type\s*\/Page(?!s)/g;
  let m;
  while ((m = re.exec(text)) !== null) count++;
  return count;
}

async function main() {
  const { db } = await import("../db/index.js");
  const { getAuditById, getIssuesForAudit } = await import(
    "../services/seo.js"
  );
  const { renderSeoAuditPdf } = await import("../services/seoPdf.js");

  const recent = await db
    .selectFrom("hwm_seo_audits")
    .selectAll()
    .where("status", "=", "done")
    .orderBy("started_at", "desc")
    .executeTakeFirstOrThrow();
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
  console.log(`Audit ${recent.id.slice(0, 8)}… — ${issues.length} issues total`);

  // Reproduce the exact filter the user used: fail + info + warn
  const filtered = issues.filter((i) =>
    ["fail", "info", "warn"].includes(i.severity)
  );
  console.log(`After filter (fail+info+warn): ${filtered.length} issues`);

  const pdf = await renderSeoAuditPdf({
    website: website as never,
    audit: audit as never,
    issues: filtered,
    routes,
    includedSeverities: ["fail", "info", "warn"],
  });

  const out = "./scripts/_out_seo-fail-info-warn.pdf";
  writeFileSync(out, pdf);
  const pageCount = countPages(pdf);
  console.log(`\nPDF: ${pdf.length} bytes · ${pageCount} pages`);
  console.log(`Saved to ${out}`);

  // Also test fail-only and full report
  for (const [name, sevs] of [
    ["fail-only", ["fail"]],
    ["warn-only", ["warn"]],
    ["fail-warn", ["fail", "warn"]],
    ["full", null],
  ] as const) {
    const subset = sevs
      ? issues.filter((i) => sevs.includes(i.severity as never))
      : issues;
    const buf = await renderSeoAuditPdf({
      website: website as never,
      audit: audit as never,
      issues: subset,
      routes,
      includedSeverities: sevs as never,
    });
    console.log(
      `  ${name.padEnd(12)} ${subset.length.toString().padStart(3)} issues → ${countPages(buf)} pages (${buf.length} bytes)`
    );
  }

  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
