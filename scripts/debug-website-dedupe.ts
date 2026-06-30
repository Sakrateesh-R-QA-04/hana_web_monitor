/**
 * Smoke `getWebsiteByBaseUrl` against live MSSQL.
 *   1. Confirms dedupeUrlKey collapses common URL variations.
 *   2. Looks up an existing website's base_url AND a variant
 *      ("trailing slash", "uppercase host") — should both hit.
 *   3. Looks up a definitely-not-in-DB URL — should return null.
 */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

async function main() {
  const { dedupeUrlKey } = await import("../lib/utils.js");

  console.log("dedupeUrlKey examples:");
  const samples = [
    "https://www.example.com",
    "https://www.example.com/",
    "HTTPS://WWW.EXAMPLE.COM/",
    "https://www.example.com/?utm=x",
    "https://www.example.com/path",
    "https://www.example.com/path/",
  ];
  for (const s of samples) {
    console.log(`  ${s.padEnd(38)} → ${dedupeUrlKey(s)}`);
  }

  // Confirm trailing-slash + case insensitive variants produce same key
  const a = dedupeUrlKey("https://acme.com");
  const b = dedupeUrlKey("https://Acme.com/");
  console.log(
    `\n  same key for /, trailing slash, case? ${a === b ? "✓ yes" : "✗ NO"}`
  );

  // Live DB check — only runs cleanly if logged into MSSQL
  // (the service helper calls requireUserId which can't work outside an
  // HTTP request scope, so we bypass it with raw Kysely).
  const { db } = await import("../db/index.js");
  const first = await db
    .selectFrom("hwm_websites")
    .select(["id", "name", "base_url"])
    .orderBy("created_at", "asc")
    .executeTakeFirst();
  if (!first) {
    console.log("\nNo websites in DB — skipping live lookup test.");
    await db.destroy();
    return;
  }

  console.log(
    `\nLive DB has ${first.name} @ ${first.base_url}\n` +
      `  dedupe key: ${dedupeUrlKey(first.base_url)}`
  );

  // Simulate the lookup the API does — fetch all + match by key
  const variants = [
    first.base_url, // exact
    first.base_url.endsWith("/")
      ? first.base_url.slice(0, -1)
      : first.base_url + "/", // toggle slash
    first.base_url.toUpperCase(), // uppercase
    "https://this-host-definitely-doesnt-exist-12345.invalid",
  ];

  const all = await db.selectFrom("hwm_websites").select(["id", "base_url"]).execute();
  for (const v of variants) {
    const k = dedupeUrlKey(v);
    const match = all.find((row) => dedupeUrlKey(row.base_url) === k);
    console.log(
      `  ${v.padEnd(55)} → ${match ? `✓ matched id ${match.id.slice(0, 8)}…` : "○ no match"}`
    );
  }
  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
