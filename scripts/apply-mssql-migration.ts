/**
 * Tiny migration applier — reads a .sql file, splits on `GO` batch
 * separators, and runs each batch through Kysely's raw `sql` API.
 *
 * Use:
 *   npx tsx scripts/apply-mssql-migration.ts db/migrations/002_indexes_phase4.sql
 *
 * `GO` is an sqlcmd-only directive — Tedious sends one batch per
 * `executeRaw` call, so we split on /^GO\s*$/m before executing. Each
 * batch's PRINT statements show up via Tedious as info messages
 * (logged to stderr by tedious itself); we don't capture them here.
 *
 * Idempotent: the migrations themselves are guarded with
 * `IF NOT EXISTS` checks, so re-running this is safe.
 */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { sql } from "kysely";

// Load env BEFORE importing db (which reads MSSQL_* at module-load).
for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

async function main() {
  // Index builds on multi-million-row tables can run for minutes;
  // override the default 15s tedious request timeout BEFORE the
  // pool is materialised. The env var is read by db/index.ts.
  process.env.MSSQL_REQUEST_TIMEOUT_MS = process.env.MSSQL_REQUEST_TIMEOUT_MS ?? "600000";
  const { db } = await import("../db/index.js");
  const arg = process.argv[2];
  if (!arg) {
    console.error("usage: tsx scripts/apply-mssql-migration.ts <path-to-sql>");
    process.exit(2);
  }

  const file = resolve(process.cwd(), arg);
  const text = await readFile(file, "utf8");

  // Split on lines that contain only `GO` (sqlcmd batch separator).
  // A batch is droppable only if it's entirely whitespace OR every
  // non-whitespace line is a comment — strip line comments + block
  // comments first, then check what's left.
  function hasExecutableContent(batch: string): boolean {
    const stripped = batch
      // remove block comments /* ... */
      .replace(/\/\*[\s\S]*?\*\//g, "")
      // remove line comments
      .replace(/^\s*--.*$/gm, "")
      .trim();
    return stripped.length > 0;
  }
  const batches = text
    .split(/^\s*GO\s*$/im)
    .map((b) => b.trim())
    .filter((b) => b.length > 0 && hasExecutableContent(b));

  console.log(`→ Applying ${batches.length} batch(es) from ${arg}`);

  let applied = 0;
  for (const [i, batch] of batches.entries()) {
    try {
      await sql.raw(batch).execute(db);
      applied++;
    } catch (e) {
      console.error(`✗ Batch ${i + 1} failed:`);
      console.error(batch.slice(0, 400));
      console.error("---");
      console.error((e as Error).message);
      process.exit(1);
    }
  }

  console.log(`✓ ${applied}/${batches.length} batches applied successfully.`);
  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
