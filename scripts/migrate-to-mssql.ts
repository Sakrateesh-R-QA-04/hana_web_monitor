/**
 * One-shot migration: Supabase Postgres → Microsoft SQL Server.
 *
 * Run with:
 *   npm run migrate:mssql                   (recommended — npm script)
 *   npx tsx scripts/migrate-to-mssql.ts     (direct invocation also works)
 *
 * Optional flags:
 *   --tables=websites,routes      Only migrate the listed tables
 *   --truncate                    DELETE target rows before insert (idempotent re-runs)
 *   --batch=1000                  Rows per bulk insert (default 1000)
 *   --skip-logs                   Skip monitoring_logs (huge table)
 *   --dry-run                     Connect, count rows, but don't write anything
 *
 * Migrates in dependency order:
 *   websites → routes → seo_audits → seo_issues → compat_builds
 *           → monitoring_logs → alerts → cron_heartbeats
 *
 * Identity columns (monitoring_logs.id, alerts.id, seo_issues.id) get
 * IDENTITY_INSERT toggled so original Postgres IDs are preserved —
 * keeps any external references intact and lets you re-run the script
 * idempotently with --truncate.
 *
 * Required env (read from .env.local automatically — same file Next.js uses):
 *   NEXT_PUBLIC_SUPABASE_URL          source Supabase project URL
 *   SUPABASE_SERVICE_ROLE_KEY         source service-role key (read-only fine too)
 *   MSSQL_SERVER                      target host (e.g. "localhost")
 *   MSSQL_DATABASE                    target db name
 *   MSSQL_USER, MSSQL_PASSWORD        SQL auth (omit both for Windows auth)
 *   MSSQL_PORT                        optional, default 1433
 *   MSSQL_TRUST_CERT                  "true" for self-signed dev certs
 *   MSSQL_INSTANCE                    optional named instance (e.g. "SQLEXPRESS")
 */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import sql from "mssql";

// Load env files in the same priority order Next.js uses:
//   .env.local        — local overrides (preferred)
//   .env              — committed defaults
// Next.js does this automatically when starting the app; standalone
// `tsx` scripts have to do it explicitly.
for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

// ── Config ───────────────────────────────────────────────────────────
const SB_URL = mustEnv("NEXT_PUBLIC_SUPABASE_URL");
const SB_KEY = mustEnv("SUPABASE_SERVICE_ROLE_KEY");

const MSSQL_USER = process.env.MSSQL_USER;
const MSSQL_PASSWORD = process.env.MSSQL_PASSWORD;
// Use SQL auth when both user+password set, Windows auth otherwise.
const useSqlAuth = !!(MSSQL_USER && MSSQL_PASSWORD);

const MSSQL_CONFIG: sql.config = {
  server: mustEnv("MSSQL_SERVER"),
  port: Number(process.env.MSSQL_PORT ?? 1433),
  database: mustEnv("MSSQL_DATABASE"),
  ...(useSqlAuth ? { user: MSSQL_USER, password: MSSQL_PASSWORD } : {}),
  options: {
    // Named instance — e.g. "SQLEXPRESS" connects to localhost\SQLEXPRESS.
    // Most local SQL Server Developer / Express installs use a named
    // instance; the default instance is unusual on Windows.
    ...(process.env.MSSQL_INSTANCE
      ? { instanceName: process.env.MSSQL_INSTANCE }
      : {}),
    encrypt: true,
    trustServerCertificate:
      (process.env.MSSQL_TRUST_CERT ?? "false").toLowerCase() === "true",
    // Trusted_Connection (Windows auth) — only when no SQL credentials given.
    ...(!useSqlAuth ? { trustedConnection: true } : {}),
  },
  pool: { max: 5, min: 0, idleTimeoutMillis: 30_000 },
  requestTimeout: 600_000, // 10 min — bulk inserts can take a while
};

// ── Flags ────────────────────────────────────────────────────────────
const args = parseArgs();
const ONLY_TABLES =
  typeof args.tables === "string" ? args.tables.split(",") : null;
const TRUNCATE = !!args.truncate;
const BATCH = Number(args.batch ?? 1000);
const SKIP_LOGS = !!args["skip-logs"];
const DRY_RUN = !!args["dry-run"];

// ── Main ─────────────────────────────────────────────────────────────
async function main() {
  console.log("→ Connecting to Supabase…");
  const sb = createClient(SB_URL, SB_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  console.log("→ Connecting to MSSQL…");
  const pool = await new sql.ConnectionPool(MSSQL_CONFIG).connect();
  console.log("  ✓ connected\n");

  const tables: TableMigration[] = [
    { name: "websites", migrate: migrateWebsites },
    { name: "routes", migrate: migrateRoutes },
    { name: "seo_audits", migrate: migrateSeoAudits },
    { name: "seo_issues", migrate: migrateSeoIssues },
    { name: "compat_builds", migrate: migrateCompatBuilds },
    ...(SKIP_LOGS
      ? []
      : [{ name: "monitoring_logs", migrate: migrateMonitoringLogs }]),
    { name: "alerts", migrate: migrateAlerts },
    { name: "cron_heartbeats", migrate: migrateCronHeartbeats },
  ];

  if (DRY_RUN) {
    console.log("Dry-run mode — connection OK, will count rows only.\n");
  }

  for (const t of tables) {
    if (ONLY_TABLES && !ONLY_TABLES.includes(t.name)) continue;
    console.log(`━━━ ${t.name} ━━━`);
    const t0 = Date.now();
    try {
      if (DRY_RUN) {
        const rows = await pullAll(sb, t.name);
        console.log(
          `  ✓ ${rows.length.toLocaleString()} rows in source (no write)`
        );
      } else {
        const n = await t.migrate(sb, pool);
        console.log(
          `  ✓ ${n.toLocaleString()} rows in ${Date.now() - t0}ms\n`
        );
      }
    } catch (e) {
      console.error(`  ✗ FAILED:`, e);
      process.exit(1);
    }
  }

  await pool.close();
  console.log("Done.");
}

// ── Per-table migration functions ────────────────────────────────────

async function migrateWebsites(sb: SupabaseClient, pool: sql.ConnectionPool) {
  await maybeTruncate(pool, "websites");
  const rows = await pullAll(sb, "websites");
  if (rows.length === 0) return 0;

  const table = new sql.Table("websites");
  table.create = false;
  table.columns.add("id", sql.UniqueIdentifier, { nullable: false });
  table.columns.add("user_id", sql.UniqueIdentifier, { nullable: false });
  table.columns.add("name", sql.NVarChar(80), { nullable: false });
  table.columns.add("base_url", sql.NVarChar(500), { nullable: false });
  table.columns.add("staging_url", sql.NVarChar(500), { nullable: true });
  table.columns.add("interval_minutes", sql.Int, { nullable: false });
  table.columns.add("alert_threshold", sql.Int, { nullable: false });
  table.columns.add("is_active", sql.Bit, { nullable: false });
  table.columns.add("alert_email", sql.NVarChar(320), { nullable: true });
  table.columns.add("sitemap_url", sql.NVarChar(500), { nullable: true });
  table.columns.add("last_synced_at", sql.DateTime2(3), { nullable: true });
  table.columns.add("redirect_map", sql.NVarChar(sql.MAX), { nullable: true });
  table.columns.add("category_url_pattern", sql.NVarChar(400), {
    nullable: true,
  });
  table.columns.add("product_url_pattern", sql.NVarChar(400), {
    nullable: true,
  });
  table.columns.add("min_products_per_category", sql.Int, { nullable: false });
  // NOTE: `slack_webhook_url` was dropped in migration 006 — Slack
  // config is now a single global setting in dbo.hwm_app_settings. The
  // one-shot Postgres→MSSQL migrator no longer copies the column.
  table.columns.add("sitemap_auto_sync", sql.Bit, { nullable: false });
  table.columns.add("sitemap_sync_interval_hours", sql.Int, {
    nullable: false,
  });
  table.columns.add("sitemap_etag", sql.NVarChar(500), { nullable: true });
  table.columns.add("sitemap_last_modified", sql.NVarChar(100), {
    nullable: true,
  });
  table.columns.add("sitemap_last_diff", sql.NVarChar(sql.MAX), {
    nullable: true,
  });
  table.columns.add("sitemap_last_error", sql.NVarChar(sql.MAX), {
    nullable: true,
  });
  table.columns.add("sitemap_last_status", sql.NVarChar(20), {
    nullable: true,
  });
  table.columns.add("created_at", sql.DateTime2(3), { nullable: false });
  table.columns.add("updated_at", sql.DateTime2(3), { nullable: false });

  for (const r of rows) {
    table.rows.add(
      r.id,
      r.user_id,
      r.name,
      r.base_url,
      r.staging_url,
      r.interval_minutes,
      r.alert_threshold,
      r.is_active,
      r.alert_email,
      r.sitemap_url,
      toDate(r.last_synced_at),
      jsonStringify(r.redirect_map ?? []),
      r.category_url_pattern,
      r.product_url_pattern,
      r.min_products_per_category ?? 12,
      r.sitemap_auto_sync ?? true,
      r.sitemap_sync_interval_hours ?? 6,
      r.sitemap_etag,
      r.sitemap_last_modified,
      jsonStringify(r.sitemap_last_diff),
      r.sitemap_last_error,
      r.sitemap_last_status,
      toDate(r.created_at),
      toDate(r.updated_at)
    );
  }

  await pool.request().bulk(table);
  return rows.length;
}

async function migrateRoutes(sb: SupabaseClient, pool: sql.ConnectionPool) {
  await maybeTruncate(pool, "routes");
  return await streamCopy(sb, pool, "routes", BATCH, (table) => {
    table.columns.add("id", sql.UniqueIdentifier, { nullable: false });
    table.columns.add("website_id", sql.UniqueIdentifier, { nullable: false });
    table.columns.add("path", sql.NVarChar(2048), { nullable: false });
    table.columns.add("is_active", sql.Bit, { nullable: false });
    table.columns.add("last_checked_at", sql.DateTime2(3), { nullable: true });
    table.columns.add("last_status", sql.NVarChar(10), { nullable: true });
    table.columns.add("created_at", sql.DateTime2(3), { nullable: false });
    return (r: any) => [
      r.id,
      r.website_id,
      r.path,
      r.is_active,
      toDate(r.last_checked_at),
      r.last_status,
      toDate(r.created_at),
    ];
  });
}

async function migrateSeoAudits(sb: SupabaseClient, pool: sql.ConnectionPool) {
  await maybeTruncate(pool, "seo_audits");
  return await streamCopy(sb, pool, "seo_audits", BATCH, (table) => {
    table.columns.add("id", sql.UniqueIdentifier, { nullable: false });
    table.columns.add("website_id", sql.UniqueIdentifier, { nullable: false });
    table.columns.add("status", sql.NVarChar(20), { nullable: false });
    table.columns.add("pages_scanned", sql.Int, { nullable: false });
    table.columns.add("score", sql.Int, { nullable: true });
    table.columns.add("summary", sql.NVarChar(sql.MAX), { nullable: true });
    table.columns.add("started_at", sql.DateTime2(3), { nullable: false });
    table.columns.add("finished_at", sql.DateTime2(3), { nullable: true });
    table.columns.add("error_message", sql.NVarChar(sql.MAX), {
      nullable: true,
    });
    table.columns.add("target_environment", sql.NVarChar(20), {
      nullable: false,
    });
    table.columns.add("target_url", sql.NVarChar(500), { nullable: true });
    return (r: any) => [
      r.id,
      r.website_id,
      r.status,
      r.pages_scanned ?? 0,
      r.score,
      jsonStringify(r.summary),
      toDate(r.started_at),
      toDate(r.finished_at),
      r.error_message,
      r.target_environment ?? "live",
      r.target_url,
    ];
  });
}

async function migrateSeoIssues(sb: SupabaseClient, pool: sql.ConnectionPool) {
  await maybeTruncate(pool, "seo_issues");
  // seo_issues.id is BIGINT IDENTITY in MSSQL — preserve original IDs.
  return await streamCopyWithIdentity(
    sb,
    pool,
    "seo_issues",
    BATCH,
    (table) => {
      table.columns.add("id", sql.BigInt, { nullable: false });
      table.columns.add("audit_id", sql.UniqueIdentifier, { nullable: false });
      table.columns.add("website_id", sql.UniqueIdentifier, {
        nullable: false,
      });
      table.columns.add("route_id", sql.UniqueIdentifier, { nullable: true });
      table.columns.add("category", sql.NVarChar(50), { nullable: false });
      // [rule] is a reserved keyword in T-SQL — must be bracketed in
      // the CREATE TABLE DDL but the bulk-insert column name passed
      // here can stay unquoted (mssql wraps it correctly).
      table.columns.add("rule", sql.NVarChar(100), { nullable: false });
      table.columns.add("severity", sql.NVarChar(20), { nullable: false });
      table.columns.add("title", sql.NVarChar(500), { nullable: false });
      table.columns.add("detail", sql.NVarChar(sql.MAX), { nullable: true });
      table.columns.add("metadata", sql.NVarChar(sql.MAX), { nullable: true });
      table.columns.add("created_at", sql.DateTime2(3), { nullable: false });
      return (r: any) => [
        r.id,
        r.audit_id,
        r.website_id,
        r.route_id,
        r.category,
        r.rule,
        r.severity,
        r.title,
        r.detail,
        jsonStringify(r.metadata),
        toDate(r.created_at),
      ];
    }
  );
}

async function migrateCompatBuilds(
  sb: SupabaseClient,
  pool: sql.ConnectionPool
) {
  await maybeTruncate(pool, "compat_builds");
  return await streamCopy(sb, pool, "compat_builds", BATCH, (table) => {
    table.columns.add("id", sql.UniqueIdentifier, { nullable: false });
    table.columns.add("website_id", sql.UniqueIdentifier, { nullable: false });
    table.columns.add("user_id", sql.UniqueIdentifier, { nullable: false });
    table.columns.add("target_url", sql.NVarChar(500), { nullable: false });
    table.columns.add("status", sql.NVarChar(20), { nullable: false });
    table.columns.add("browsers", sql.NVarChar(sql.MAX), { nullable: false });
    table.columns.add("screenshots", sql.NVarChar(sql.MAX), {
      nullable: false,
    });
    table.columns.add("error_message", sql.NVarChar(sql.MAX), {
      nullable: true,
    });
    table.columns.add("started_at", sql.DateTime2(3), { nullable: false });
    table.columns.add("finished_at", sql.DateTime2(3), { nullable: true });
    return (r: any) => [
      r.id,
      r.website_id,
      r.user_id,
      r.target_url,
      r.status,
      jsonStringify(r.browsers ?? []),
      jsonStringify(r.screenshots ?? []),
      r.error_message,
      toDate(r.started_at),
      toDate(r.finished_at),
    ];
  });
}

async function migrateMonitoringLogs(
  sb: SupabaseClient,
  pool: sql.ConnectionPool
) {
  await maybeTruncate(pool, "monitoring_logs");
  // monitoring_logs.id is BIGINT IDENTITY — preserve original IDs.
  return await streamCopyWithIdentity(
    sb,
    pool,
    "monitoring_logs",
    BATCH,
    (table) => {
      table.columns.add("id", sql.BigInt, { nullable: false });
      table.columns.add("route_id", sql.UniqueIdentifier, { nullable: false });
      table.columns.add("website_id", sql.UniqueIdentifier, {
        nullable: false,
      });
      table.columns.add("status", sql.NVarChar(10), { nullable: false });
      table.columns.add("status_code", sql.Int, { nullable: true });
      table.columns.add("response_ms", sql.Int, { nullable: true });
      table.columns.add("error_message", sql.NVarChar(sql.MAX), {
        nullable: true,
      });
      table.columns.add("checked_at", sql.DateTime2(3), { nullable: false });
      // checked_at is NOT NULL in the schema — if a Postgres row has a
      // non-parseable timestamp (e.g. 'infinity', or some other corrupt
      // value), we skip it with a warning rather than poisoning the
      // whole bulk-insert batch.
      return (r: any) => {
        const checkedAt = toDate(r.checked_at);
        if (!checkedAt) {
          console.warn(
            `\n  ⚠️  monitoring_logs id=${r.id}: invalid checked_at=${JSON.stringify(r.checked_at)} — skipping`
          );
          return "skip" as const;
        }
        return [
          r.id,
          r.route_id,
          r.website_id,
          r.status,
          r.status_code,
          r.response_ms,
          r.error_message,
          checkedAt,
        ];
      };
    }
  );
}

async function migrateAlerts(sb: SupabaseClient, pool: sql.ConnectionPool) {
  await maybeTruncate(pool, "alerts");
  return await streamCopyWithIdentity(sb, pool, "alerts", BATCH, (table) => {
    table.columns.add("id", sql.BigInt, { nullable: false });
    table.columns.add("route_id", sql.UniqueIdentifier, { nullable: false });
    table.columns.add("type", sql.NVarChar(20), { nullable: false });
    table.columns.add("message", sql.NVarChar(sql.MAX), { nullable: true });
    table.columns.add("email_sent", sql.Bit, { nullable: false });
    table.columns.add("slack_notified_at", sql.DateTime2(3), { nullable: true });
    table.columns.add("created_at", sql.DateTime2(3), { nullable: false });
    return (r: any) => {
      const createdAt = toDate(r.created_at);
      if (!createdAt) {
        console.warn(
          `\n  ⚠️  alerts id=${r.id}: invalid created_at=${JSON.stringify(r.created_at)} — skipping`
        );
        return "skip" as const;
      }
      return [
        r.id,
        r.route_id,
        r.type,
        r.message,
        r.email_sent ?? false,
        toDate(r.slack_notified_at),
        createdAt,
      ];
    };
  });
}

async function migrateCronHeartbeats(
  sb: SupabaseClient,
  pool: sql.ConnectionPool
) {
  await maybeTruncate(pool, "cron_heartbeats");
  const rows = await pullAll(sb, "cron_heartbeats");
  if (rows.length === 0) return 0;
  for (const r of rows) {
    await pool
      .request()
      .input("name", sql.NVarChar(50), r.name)
      .input("last_seen_at", sql.DateTime2(3), toDate(r.last_seen_at))
      .query(
        `MERGE dbo.hwm_cron_heartbeats AS t
         USING (SELECT @name AS name) AS s ON t.name = s.name
         WHEN MATCHED THEN UPDATE SET last_seen_at = @last_seen_at
         WHEN NOT MATCHED THEN INSERT (name, last_seen_at) VALUES (@name, @last_seen_at);`
      );
  }
  return rows.length;
}

// ── Helpers ──────────────────────────────────────────────────────────

interface TableMigration {
  name: string;
  migrate: (sb: SupabaseClient, pool: sql.ConnectionPool) => Promise<number>;
}

/**
 * Page through ALL rows of a Supabase table.
 *
 * Auto-picks pagination strategy:
 *   * "keyset"  — `WHERE id > lastSeen ORDER BY id LIMIT N`. Constant
 *                 cost per page regardless of depth. Required for tables
 *                 with millions of rows; OFFSET pagination would force
 *                 Postgres to skip-scan and trip the 8s statement_timeout.
 *   * "offset"  — `LIMIT N OFFSET pageSize*N`. Simpler but quadratic
 *                 cost as offset grows. Fine for tables under ~50K rows.
 *
 * Tables with a numeric monotonic `id` column (BIGSERIAL in PG) use
 * keyset by default. Pass `keyColumn` explicitly to override (or pass
 * an empty string to force offset).
 */
async function pullAll(
  sb: SupabaseClient,
  table: string,
  pageSize = 1000,
  keyColumn: string | null = "id"
): Promise<any[]> {
  // Detect whether the chosen key is numeric. We do that by fetching
  // the first row up-front: if the value is a number → keyset; if a
  // uuid string → fall back to offset (UUIDs aren't naturally ordered
  // for this purpose). This avoids per-table hard-coding.
  let useKeyset = false;
  let firstRow: Record<string, unknown> | null = null;
  if (keyColumn) {
    const { data: probe } = await sb.from(table).select("*").limit(1);
    firstRow = probe?.[0] ?? null;
    useKeyset =
      firstRow !== null &&
      typeof (firstRow as Record<string, unknown>)[keyColumn] === "number";
  }

  const out: Record<string, unknown>[] = [];

  if (useKeyset) {
    let lastId: number | null = null;
    while (true) {
      let q = sb
        .from(table)
        .select("*")
        .order(keyColumn!, { ascending: true })
        .limit(pageSize);
      if (lastId !== null) q = q.gt(keyColumn!, lastId);
      const { data, error } = await q;
      if (error) throw new Error(`pullAll(${table}): ${error.message}`);
      if (!data || data.length === 0) break;
      out.push(...(data as Record<string, unknown>[]));
      process.stdout.write(`  fetched ${out.length}…\r`);
      lastId = (data[data.length - 1] as Record<string, unknown>)[
        keyColumn!
      ] as number;
      if (data.length < pageSize) break;
    }
  } else {
    // Offset pagination — fine for small tables; the SQL becomes
    // LIMIT N OFFSET (pageSize * page).
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await sb
        .from(table)
        .select("*")
        .range(offset, offset + pageSize - 1);
      if (error) throw new Error(`pullAll(${table}): ${error.message}`);
      if (!data || data.length === 0) break;
      out.push(...(data as Record<string, unknown>[]));
      process.stdout.write(`  fetched ${out.length}…\r`);
      if (data.length < pageSize) break;
    }
  }

  if (out.length > 0) process.stdout.write("\n");
  return out;
}

/** Sentinel returned by a row mapper when the source row is corrupt
 *  and should be skipped. The streamCopy loop logs and excludes it. */
type RowValues = (string | number | boolean | Date | null)[];
type RowMapper = (row: any) => RowValues | "skip";

/** Bulk-copy rows in batches without IDENTITY_INSERT. */
async function streamCopy(
  sb: SupabaseClient,
  pool: sql.ConnectionPool,
  tableName: string,
  batchSize: number,
  defineColumns: (table: sql.Table) => RowMapper
): Promise<number> {
  const rows = await pullAll(sb, tableName);
  if (rows.length === 0) return 0;
  let written = 0;
  let skipped = 0;

  for (let i = 0; i < rows.length; i += batchSize) {
    const batch = rows.slice(i, i + batchSize);
    const table = new sql.Table(tableName);
    table.create = false;
    const rowMap = defineColumns(table);
    for (const r of batch) {
      const values = rowMap(r);
      if (values === "skip") {
        skipped++;
        continue;
      }
      table.rows.add(...values);
    }
    if (table.rows.length === 0) continue; // entire batch skipped
    try {
      await pool.request().bulk(table);
    } catch (e) {
      // Surface a more actionable message — bulk failures usually point
      // at one bad column value among 5000 rows. Re-throw so the outer
      // try/catch in main() handles it, but at least the user sees the
      // batch range to narrow the search.
      const first = batch[0]?.id ?? batch[0]?.created_at ?? "?";
      const last =
        batch[batch.length - 1]?.id ??
        batch[batch.length - 1]?.created_at ??
        "?";
      console.error(
        `  ✗ batch failed (${tableName}) — id range ${first} … ${last}`
      );
      throw e;
    }
    written += table.rows.length;
    process.stdout.write(
      `  inserted ${written.toLocaleString()}/${rows.length.toLocaleString()}\r`
    );
  }
  process.stdout.write("\n");
  if (skipped > 0) {
    console.log(`  ⚠️  skipped ${skipped} row(s) with invalid data`);
  }
  return written;
}

/** Bulk-copy with IDENTITY_INSERT enabled, for tables whose IDs we
 *  want to preserve (monitoring_logs.id, alerts.id, seo_issues.id). */
async function streamCopyWithIdentity(
  sb: SupabaseClient,
  pool: sql.ConnectionPool,
  tableName: string,
  batchSize: number,
  defineColumns: (table: sql.Table) => RowMapper
): Promise<number> {
  await pool.request().query(`SET IDENTITY_INSERT dbo.${tableName} ON;`);
  try {
    return await streamCopy(sb, pool, tableName, batchSize, defineColumns);
  } finally {
    await pool.request().query(`SET IDENTITY_INSERT dbo.${tableName} OFF;`);
  }
}

async function maybeTruncate(pool: sql.ConnectionPool, table: string) {
  if (!TRUNCATE) return;
  // FK-aware truncation: DELETE keeps FKs valid as we go in dependency order.
  await pool.request().query(`DELETE FROM dbo.${table};`);
  console.log(`  cleared dbo.${table}`);
}

/**
 * Parse a Postgres timestamp string into a JS Date, returning null
 * for null/undefined/empty/invalid values.
 *
 * Why we have to be defensive here: bulk-insert into MSSQL DATETIME2
 * fails with "OLE DB STREAM provider returned invalid data" the moment
 * a single Invalid Date object slips into the column buffer. PG can
 * legally store special values like "infinity" / "-infinity" which
 * `new Date(...)` returns as NaN-time. We catch those here so the
 * caller can decide to skip the row entirely.
 */
function toDate(v: string | null | undefined): Date | null {
  if (v == null || v === "") return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return null;
  return d;
}

function jsonStringify(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === "string") return v; // already JSON
  return JSON.stringify(v);
}

function mustEnv(k: string): string {
  const v = process.env[k];
  if (!v) {
    console.error(`Missing required env var: ${k}`);
    process.exit(1);
  }
  return v;
}

function parseArgs(): Record<string, string | true> {
  const out: Record<string, string | true> = {};
  for (const a of process.argv.slice(2)) {
    if (!a.startsWith("--")) continue;
    const [k, v] = a.slice(2).split("=");
    out[k] = v ?? true;
  }
  return out;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});