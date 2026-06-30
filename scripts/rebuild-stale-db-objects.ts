/**
 * Rebuild every DB-side proc / view / trigger whose body references
 * the old unprefixed table names. Reads each object's current body
 * from sys.sql_modules, rewrites table references with the hwm_
 * prefix, drops the object, and recreates it from the rewritten body.
 *
 *   npx tsx scripts/rebuild-stale-db-objects.ts            # dry run
 *   npx tsx scripts/rebuild-stale-db-objects.ts --apply    # commit
 *
 * Targets the 10 objects find-stale-db-refs.ts flagged after the
 * sp_rename of every table. After this completes, the smoke test
 * should pass.
 */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { sql, type Kysely } from "kysely";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

const OLD_TABLES = [
  "users","websites","routes","monitoring_logs","alerts","cron_heartbeats",
  "scheduled_jobs","app_settings","compat_builds","seo_audits","seo_issues",
  "website_uptime_stats_cache","sitemap_diffs","site_redirects",
  "exclusion_rules","exclusion_matches","website_redirect_rules",
  "website_rules_csv_status",
];

function rewriteBody(definition: string): string {
  let out = definition;
  for (const t of OLD_TABLES) {
    // dbo.<table> → dbo.hwm_<table>, but ONLY where it's not already
    // prefixed (negative-lookbehind would be ideal but JS regex
    // supports it now). Skip if it's already dbo.hwm_<table>.
    out = out.replace(
      new RegExp(`\\bdbo\\.${t}\\b(?!_hwm|.{0,3}hwm)`, "g"),
      `dbo.hwm_${t}`
    );
  }
  // Defensive: collapse any accidental double-prefix.
  out = out.replace(/dbo\.hwm_hwm_/g, "dbo.hwm_");
  return out;
}

interface Module {
  schema: string;
  name: string;
  type_short: string;
  type_desc: string;
  definition: string;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const { db } = await import("../db/index.js");

  // Pull every proc/view/function/trigger whose body still mentions
  // an unprefixed table.
  const mods = await sql<Module>`
    SELECT
      OBJECT_SCHEMA_NAME(m.object_id) AS [schema],
      OBJECT_NAME(m.object_id)        AS name,
      o.type                          AS type_short,
      o.type_desc                     AS type_desc,
      m.definition                    AS definition
    FROM sys.sql_modules m
    JOIN sys.objects o ON o.object_id = m.object_id
    WHERE o.type IN ('P','V','FN','IF','TF','TR')
  `.execute(db);

  const offenders = mods.rows.filter((m) =>
    OLD_TABLES.some((t) => {
      const re = new RegExp(`\\bdbo\\.${t}\\b(?!_hwm|.{0,3}hwm)`);
      return re.test(m.definition);
    })
  );

  console.log(`\n=== ${offenders.length} object(s) need rebuild ===\n`);

  let rebuilt = 0;
  let failed = 0;
  for (const m of offenders) {
    const newBody = rewriteBody(m.definition);
    if (newBody === m.definition) {
      console.log(`  ${m.schema}.${m.name} — no change after rewrite (skip)`);
      continue;
    }
    console.log(`  ${m.type_desc.padEnd(22)} ${m.schema}.${m.name}`);
    if (!apply) continue;

    // Execute drop + create. The definition begins with CREATE; we
    // could ALTER instead, but DROP+CREATE handles every object type
    // uniformly (CREATE OR ALTER doesn't exist for triggers/views
    // pre-2022, and we want to stay portable on SQL Express).
    const dropType = m.type_short.trim();
    const dropVerb =
      dropType === "P" ? "PROCEDURE"
      : dropType === "V" ? "VIEW"
      : dropType === "TR" ? "TRIGGER"
      : "FUNCTION";

    try {
      await sql.raw(
        `IF OBJECT_ID('${m.schema}.${m.name}', '${dropType}') IS NOT NULL DROP ${dropVerb} ${m.schema}.${m.name};`
      ).execute(db);
      await sql.raw(newBody).execute(db);
      console.log(`    ✓ rebuilt`);
      rebuilt++;
    } catch (e) {
      console.log(`    ✗ FAILED: ${e instanceof Error ? e.message : e}`);
      failed++;
    }
  }
  console.log(
    `\n${apply ? "APPLIED" : "DRY-RUN"}: ${rebuilt} rebuilt, ${failed} failed.${apply ? "" : "\n(re-run with --apply to commit)"}\n`
  );
  await db.destroy();
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error("Fatal:", e); process.exit(1); });
