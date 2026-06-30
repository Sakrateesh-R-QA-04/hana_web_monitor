/**
 * Smoke test for the new SEO notifications data path:
 *
 *   listFinishedAuditsSince(sinceIso, limit) → SeoAuditRow[]
 *
 * Confirms the helper round-trips correctly through whichever
 * backend the env flags select. Doesn't hit the HTTP endpoint
 * directly — that requires a running server + auth — but exercises
 * everything below the auth check.
 *
 *   npm run seo:smoke
 */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

async function main() {
  // Defer imports — env must be loaded first.
  const { listFinishedAuditsSince } = await import("../services/seoData.js");
  const { listWebsiteNames } = await import("../services/dashboardData.js");
  const { db } = await import("../db/index.js");

  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const since30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

  console.log("→ Smoke testing /api/seo/notifications data path");
  console.log("");

  const websites = await listWebsiteNames();
  console.log(`  ✓ listWebsiteNames → ${websites.length} site(s)`);

  const audits24h = await listFinishedAuditsSince(since24h, 20);
  console.log(`  ✓ listFinishedAuditsSince(24h ago) → ${audits24h.length} audit(s)`);

  const audits30d = await listFinishedAuditsSince(since30d, 20);
  console.log(`  ✓ listFinishedAuditsSince(30d ago) → ${audits30d.length} audit(s)`);

  // Sanity — every returned audit has the shape the client expects.
  for (const a of audits30d.slice(0, 5)) {
    const ok =
      typeof a.id === "string" &&
      typeof a.website_id === "string" &&
      (a.status === "done" || a.status === "failed") &&
      typeof a.started_at === "string";
    if (!ok) {
      console.error(`  ✗ Malformed audit row:`, a);
      process.exit(1);
    }
  }
  if (audits30d.length > 0) {
    const sample = audits30d[0];
    console.log(
      `      sample: ${sample.status} · ${sample.id.slice(0, 8)}… · ${sample.finished_at ?? "null"}`
    );
  }

  await db.destroy();
  console.log("");
  console.log("✓ SEO notifications data path is healthy.");
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
