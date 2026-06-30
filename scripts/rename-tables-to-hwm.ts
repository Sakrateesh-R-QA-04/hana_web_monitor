/**
 * One-shot file refactor: rename every application table reference to
 * carry an `hwm_` prefix (Hana Web Monitor — distinguishes this app's
 * tables when the database is shared with other apps).
 *
 * Three layers updated by this script:
 *
 *   1. db/schema.ts — Kysely Database interface keys get hwm_ prefix.
 *   2. All .ts files under services/, scripts/, app/, lib/, db/, components/
 *      — Kysely calls like .selectFrom("<table>"), .insertInto(...),
 *      .updateTable(...), .deleteFrom(...), and raw SQL templates that
 *      reference dbo.<table>.
 *   3. All db/migrations/*.sql files — CREATE TABLE, ALTER TABLE, FK
 *      REFERENCES, OBJECT_ID('dbo.<x>'), COL_LENGTH('dbo.<x>',…),
 *      indexes named after tables, and ON dbo.<table> trigger targets.
 *
 * Run dry-first to inspect:
 *   npx tsx scripts/rename-tables-to-hwm.ts
 *
 * Then commit:
 *   npx tsx scripts/rename-tables-to-hwm.ts --apply
 *
 * The script is idempotent: a second `--apply` run produces a zero
 * diff because the patterns no longer match (they're already
 * prefixed).
 */
import { readdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { resolve, relative, join, extname } from "node:path";

const ROOT = resolve(process.cwd());
const PREFIX = "hwm_";

// ── Configuration ────────────────────────────────────────────────────
const TABLES = [
  "users",
  "websites",
  "routes",
  "monitoring_logs",
  "alerts",
  "cron_heartbeats",
  "scheduled_jobs",
  "app_settings",
  "compat_builds",
  "seo_audits",
  "seo_issues",
  "website_uptime_stats_cache",
  "sitemap_diffs",
  "site_redirects",
  "exclusion_rules",
  "exclusion_matches",
  "website_redirect_rules",
  "website_rules_csv_status",
] as const;

const PROCS = [
  "run_monitoring_cleanup",
  "refresh_website_uptime_stats",
] as const;

// Indexes named after tables — rename them too for symmetry.
const INDEXES = [
  "idx_alerts_type_created_at",
  "idx_alerts_pending_slack_notify",
  "idx_monitoring_logs_route_checked",
  "idx_routes_website_id_active",
  "idx_routes_is_active_last_status",
  "idx_compat_builds_website_started",
  "idx_compat_builds_queued",
  "idx_seo_audits_status_finished",
  "idx_seo_audits_website_started",
  "idx_seo_issues_audit",
];

// Directories whose .ts files get scanned.
const TS_DIRS = ["services", "scripts", "app", "lib", "db", "components"];
const TS_ROOT_FILES = ["auth.ts"];

// Files / dirs we never touch.
const SKIP_DIRS = new Set(["node_modules", ".next", "dist"]);

// Files we never touch:
//  - *.supabase.ts: Supabase Postgres tables shouldn't be renamed.
//  - types/database.ts: Supabase generated types — same reason.
//  - 000a_pre_rename_to_hwm.sql: deliberately contains BOTH old and
//    new names (it's the rename script itself). Re-running this
//    file's substitutions would collapse old==new and break the
//    rename logic on fresh-DB applies.
function isSkippedFile(absPath: string): boolean {
  if (absPath.endsWith(".supabase.ts")) return true;
  if (absPath.endsWith("types/database.ts") || absPath.endsWith("types\\database.ts")) return true;
  if (absPath.endsWith("000a_pre_rename_to_hwm.sql")) return true;
  return false;
}

interface Replacement {
  pattern: RegExp;
  replace: string;
  description: string;
}

/** Build the JS/TS replacement set — applied to every kept .ts file. */
function buildTsReplacements(): Replacement[] {
  const out: Replacement[] = [];
  for (const t of TABLES) {
    const newName = `${PREFIX}${t}`;
    // Kysely call sites — quoted string args
    out.push({
      pattern: new RegExp(`(selectFrom|insertInto|updateTable|deleteFrom)\\(("|')(${t})(?=\\2| as )`, "g"),
      replace: `$1($2${newName}`,
      description: `Kysely call → "${newName}"`,
    });
    // Kysely join methods — same shape, different verbs
    out.push({
      pattern: new RegExp(`(innerJoin|leftJoin|rightJoin|fullJoin)\\(("|')(${t})(?=\\2| as )`, "g"),
      replace: `$1($2${newName}`,
      description: `Kysely join → "${newName}"`,
    });
    // Qualified column references in Kysely strings: "table.column"
    out.push({
      pattern: new RegExp(`("|')${t}\\.([a-zA-Z_][\\w]*)\\1`, "g"),
      replace: `$1${newName}.$2$1`,
      description: `Qualified col → "${newName}.col"`,
    });
    // Qualified column with alias: "table.column as alias" (regex above
    // requires the closing quote right after the column — the alias
    // form needs its own rule).
    out.push({
      pattern: new RegExp(`("|')${t}(\\.[a-zA-Z_][\\w]*\\s+as\\s+)`, "g"),
      replace: `$1${newName}$2`,
      description: `Qualified col with alias → "${newName}.col as …"`,
    });
    // Raw SQL `dbo.<table>` in template literals
    out.push({
      pattern: new RegExp(`\\bdbo\\.${t}\\b`, "g"),
      replace: `dbo.${newName}`,
      description: `dbo.${t} → dbo.${newName}`,
    });
  }
  for (const p of PROCS) {
    const newName = `${PREFIX}${p}`;
    out.push({
      pattern: new RegExp(`\\bdbo\\.${p}\\b`, "g"),
      replace: `dbo.${newName}`,
      description: `proc dbo.${p} → dbo.${newName}`,
    });
  }
  return out;
}

/**
 * The Database interface keys live ONLY in db/schema.ts. Pattern
 * matches generic object literals too (e.g. `{ routes: [...] }`),
 * so we deliberately scope it to one file.
 */
function buildSchemaReplacements(): Replacement[] {
  const out: Replacement[] = [];
  for (const t of TABLES) {
    const newName = `${PREFIX}${t}`;
    out.push({
      pattern: new RegExp(`(^|\\n)(\\s*)(${t}): `, "g"),
      replace: `$1$2${newName}: `,
      description: `schema.ts Database key → ${newName}`,
    });
  }
  return out;
}

/** Build the SQL replacement set. */
function buildSqlReplacements(): Replacement[] {
  const out: Replacement[] = [];
  for (const t of TABLES) {
    const newName = `${PREFIX}${t}`;
    // `dbo.<table>` (most common in our migrations)
    out.push({
      pattern: new RegExp(`\\bdbo\\.${t}\\b`, "g"),
      replace: `dbo.${newName}`,
      description: `SQL dbo.${t} → dbo.${newName}`,
    });
    // Quoted as N'dbo.<table>' for OBJECT_ID etc.
    out.push({
      pattern: new RegExp(`'dbo\\.${t}'`, "g"),
      replace: `'dbo.${newName}'`,
      description: `OBJECT_ID('dbo.${t}') → ('dbo.${newName}')`,
    });
    out.push({
      pattern: new RegExp(`N'dbo\\.${t}'`, "g"),
      replace: `N'dbo.${newName}'`,
      description: `OBJECT_ID(N'dbo.${t}') → (N'dbo.${newName}')`,
    });
    // `CREATE TABLE dbo.<table>` (already covered by dbo.<t>)
    // `ALTER TABLE dbo.<table>` (covered)
    // `name = '<table>'` in sys.tables checks → those use bare table name
    out.push({
      pattern: new RegExp(`(WHERE\\s+name\\s*=\\s*N?')${t}(')`, "gi"),
      replace: `$1${newName}$2`,
      description: `sys.tables name check '${t}' → '${newName}'`,
    });
  }
  for (const p of PROCS) {
    const newName = `${PREFIX}${p}`;
    out.push({
      pattern: new RegExp(`\\bdbo\\.${p}\\b`, "g"),
      replace: `dbo.${newName}`,
      description: `proc dbo.${p} → dbo.${newName}`,
    });
  }
  for (const idx of INDEXES) {
    const newName = `${PREFIX}${idx}`;
    out.push({
      pattern: new RegExp(`\\b${idx}\\b`, "g"),
      replace: newName,
      description: `index ${idx} → ${newName}`,
    });
  }
  return out;
}

interface FileEdit {
  path: string;
  byPattern: Map<string, number>;
}

function walkDir(dir: string, out: string[]): void {
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (SKIP_DIRS.has(e.name)) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) walkDir(full, out);
    else if (e.isFile()) out.push(full);
  }
}

function collectFiles(): { ts: string[]; sql: string[] } {
  const all: string[] = [];
  for (const d of TS_DIRS) walkDir(join(ROOT, d), all);
  for (const f of TS_ROOT_FILES) {
    const p = join(ROOT, f);
    try { statSync(p); all.push(p); } catch {/* skip */}
  }
  const ts = all.filter((p) => p.endsWith(".ts") || p.endsWith(".tsx"));
  const sql = all.filter((p) => p.endsWith(".sql"));
  return { ts, sql };
}

function applyReplacements(
  source: string,
  rules: Replacement[]
): { changed: string; perRule: Map<string, number> } {
  let out = source;
  const perRule = new Map<string, number>();
  for (const r of rules) {
    let count = 0;
    out = out.replace(r.pattern, (match: string, ...args: unknown[]) => {
      count++;
      return typeof r.replace === "string"
        ? r.replace
            .replace(/\$1/g, () => String(args[0] ?? ""))
            .replace(/\$2/g, () => String(args[1] ?? ""))
        : (r.replace as (m: string) => string)(match);
    });
    if (count > 0) perRule.set(r.description, count);
  }
  return { changed: out, perRule };
}

function main() {
  const apply = process.argv.includes("--apply");
  const { ts, sql } = collectFiles();
  const tsRules = buildTsReplacements();
  const schemaRules = buildSchemaReplacements();
  const sqlRules = buildSqlReplacements();
  const edits: FileEdit[] = [];

  for (const p of ts) {
    if (isSkippedFile(p)) continue;
    const isSchemaFile = p.endsWith("db/schema.ts") || p.endsWith("db\\schema.ts");
    const rules = isSchemaFile ? [...tsRules, ...schemaRules] : tsRules;
    const src = readFileSync(p, "utf8");
    const { changed, perRule } = applyReplacements(src, rules);
    if (changed !== src) {
      edits.push({ path: p, byPattern: perRule });
      if (apply) writeFileSync(p, changed, "utf8");
    }
  }
  for (const p of sql) {
    if (isSkippedFile(p)) continue;
    const src = readFileSync(p, "utf8");
    const { changed, perRule } = applyReplacements(src, sqlRules);
    if (changed !== src) {
      edits.push({ path: p, byPattern: perRule });
      if (apply) writeFileSync(p, changed, "utf8");
    }
  }

  console.log(
    `\n=== ${apply ? "APPLIED" : "DRY-RUN"} ${edits.length} file(s) ===\n`
  );
  for (const e of edits) {
    console.log(`  ${relative(ROOT, e.path)}`);
    const sorted = Array.from(e.byPattern.entries()).sort(
      (a, b) => b[1] - a[1]
    );
    for (const [rule, n] of sorted) {
      console.log(`    ${String(n).padStart(4)} × ${rule}`);
    }
  }

  if (!apply) {
    console.log(
      `\n(dry-run — re-run with \`--apply\` to write the changes)\n`
    );
  }
}

main();
