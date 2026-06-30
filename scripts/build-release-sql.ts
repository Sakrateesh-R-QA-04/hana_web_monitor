/**
 * Build a single consolidated release SQL by concatenating every file
 * in db/migrations/ in numeric order. The output is written to
 * db/release/release.sql for human review before applying to the VM.
 *
 * Every migration is already idempotent (IF NOT EXISTS / IF OBJECT_ID
 * guards), so running the consolidated script on a partially-migrated
 * DB is safe.
 *
 *   --fresh   omit the 000a_pre_rename_to_hwm.sql block. Use when the
 *             target DB is brand new and has no legacy unprefixed
 *             tables to rename — the rename block is dead weight there
 *             and tripping over its "old name" references makes
 *             reviewers nervous even though it's a no-op.
 *
 * Usage:
 *   npx tsx scripts/build-release-sql.ts            # full (with 000a)
 *   npx tsx scripts/build-release-sql.ts --fresh    # fresh-DB only
 */
import { readdirSync, readFileSync, mkdirSync, writeFileSync, statSync } from "node:fs";
import { resolve, basename } from "node:path";

const MIGRATIONS_DIR = resolve(process.cwd(), "db/migrations");
const OUT_DIR = resolve(process.cwd(), "db/release");
const FRESH = process.argv.includes("--fresh");
const OUT_FILE = resolve(OUT_DIR, "release.sql");

function divider(text: string): string {
  const bar = "-".repeat(78);
  return `\n${bar}\n-- ${text}\n${bar}\n`;
}

function main() {
  // Pick every .sql file, sort lexicographically (filenames are
  // 001_…, 002_…, … so lex sort == numeric order). On --fresh the
  // 000a rename block is dropped — it's a no-op on an empty DB but
  // its references to old unprefixed names confuse reviewers.
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .filter((f) => !(FRESH && f.startsWith("000a")))
    .sort();

  if (files.length === 0) {
    console.error("No .sql files found in", MIGRATIONS_DIR);
    process.exit(1);
  }

  const parts: string[] = [];
  // Use line comments (--) instead of a block comment for the header.
  // Block comments break here because T-SQL supports nested /* … */,
  // and the literal string "db/migrations/*.sql" contains a "/*"
  // which would open a nested comment that the original closing */
  // can't balance — everything downstream gets treated as commented
  // out. Line comments side-step the issue entirely.
  parts.push(
    [
      "-- =====================================================================",
      `-- Hana Web Monitor — consolidated release script${FRESH ? " (FRESH DB)" : ""}`,
      "-- =====================================================================",
      "--",
      "-- Auto-generated from db/migrations/ by scripts/build-release-sql.ts.",
      "-- Every individual migration is idempotent (IF NOT EXISTS /",
      "-- IF OBJECT_ID guards), so the whole script can be safely applied",
      "-- to a partially-migrated database.",
      "--",
      ...(FRESH
        ? [
            "-- Mode: --fresh. The 000a_pre_rename_to_hwm.sql block is omitted",
            "-- because this release is intended for a brand-new database where",
            "-- no legacy unprefixed tables exist. Every CREATE TABLE below",
            "-- already uses the dbo.hwm_<name> form.",
            "--",
          ]
        : []),
      `-- Total migrations: ${files.length}`,
      `-- Generated:        ${new Date().toISOString()}`,
      "--",
      "-- Apply on the VM with one of:",
      "--",
      "--   sqlcmd -S <server>\\<instance> -d hana_web_monitor -U <user> \\",
      "--          -P '<pass>' -b -i db/release/release.sql",
      "--",
      "--   (-b makes sqlcmd exit with non-zero on the first error.)",
      "--",
      "-- Or, batch-by-batch through the project's own applier:",
      "--",
      "--   npm run db:apply -- db/release/release.sql",
      "--",
      "-- Apply order (mirrors the production apply sequence):",
      ...files.map((f) => `--   ${f}`),
      "-- =====================================================================",
      "",
      "SET NOCOUNT ON;",
      "GO",
      "",
    ].join("\n")
  );

  for (const f of files) {
    const path = resolve(MIGRATIONS_DIR, f);
    const stat = statSync(path);
    const body = readFileSync(path, "utf8");
    parts.push(divider(`${basename(f)}  (${stat.size} bytes)`));
    parts.push(body.trimEnd());
    parts.push("\n");
  }

  parts.push(divider("end of release"));
  parts.push("PRINT 'Hana Web Monitor release applied — see migration PRINT lines above for per-step outcomes.';\nGO\n");

  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(OUT_FILE, parts.join(""), "utf8");

  const totalBytes = statSync(OUT_FILE).size;
  console.log(
    `\n  ✓ Wrote ${OUT_FILE}\n  ${files.length} migration(s) · ${(totalBytes / 1024).toFixed(1)} KB\n`
  );
  console.log("  Files included:");
  for (const f of files) console.log(`    ${f}`);
}

main();
