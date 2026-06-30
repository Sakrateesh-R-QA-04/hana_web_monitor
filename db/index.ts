/**
 * Single source of truth for the MSSQL connection.
 *
 * Reads connection settings from the same env vars the migration script
 * uses (MSSQL_SERVER, MSSQL_DATABASE, etc.), so a single .env.local
 * config drives both the one-shot data migration and the live app.
 *
 * Exports:
 *   * `db` — the typed Kysely instance every service should import.
 *   * `closeDb()` — graceful shutdown for the cron daemon / scripts.
 *   * Re-exports the `Database` type so callers don't need two imports.
 *
 * Pool tuning:
 *   max 20 connections is conservative — bumps to 50 if the monitor
 *   sweep at scale (500+ sites) saturates it. Watch sys.dm_exec_sessions
 *   to confirm. The cron daemon is the heaviest consumer.
 */
import { Kysely, MssqlDialect } from "kysely";
import * as tarn from "tarn";
import * as tedious from "tedious";
import type { Database } from "./schema";
import { DateToIsoStringPlugin } from "./plugin-date-to-iso";

export type { Database } from "./schema";

// ── Required env vars ────────────────────────────────────────────────
function mustEnv(k: string): string {
  const v = process.env[k];
  if (!v) {
    throw new Error(
      `Missing required env var: ${k}. ` +
        `Set it in .env.local — see scripts/migrate-to-mssql.env.example.`
    );
  }
  return v;
}

const MSSQL_SERVER = mustEnv("MSSQL_SERVER");
const MSSQL_DATABASE = mustEnv("MSSQL_DATABASE");
const MSSQL_PORT = Number(process.env.MSSQL_PORT ?? 1433);
const MSSQL_INSTANCE = process.env.MSSQL_INSTANCE; // optional named instance
const MSSQL_USER = process.env.MSSQL_USER;
const MSSQL_PASSWORD = process.env.MSSQL_PASSWORD;
const MSSQL_TRUST_CERT =
  (process.env.MSSQL_TRUST_CERT ?? "false").toLowerCase() === "true";
// Tedious's default request timeout is 15s — too short for index
// builds on multi-million-row tables and for the migration script.
// Override via MSSQL_REQUEST_TIMEOUT_MS for those cases.
const MSSQL_REQUEST_TIMEOUT_MS =
  Number(process.env.MSSQL_REQUEST_TIMEOUT_MS) || 60_000;

// Tedious's default connectTimeout is 15s. For named instances
// (localhost\SQLEXPRESS), tedious has to first contact the SQL Browser
// service over UDP 1434 to discover the dynamic port before the actual
// TCP connect. Under concurrent load that lookup can stall past 15s
// and we get "Failed to connect to ... in 15000ms" errors. 30s gives
// the discovery enough headroom without hiding genuine outages.
const MSSQL_CONNECT_TIMEOUT_MS =
  Number(process.env.MSSQL_CONNECT_TIMEOUT_MS) || 30_000;

// Pool size. Parallel monitor sweeps + parallel sitemap sync + the SEO
// audit scheduler + stats refresh + dashboard page reads can easily
// need 30+ connections simultaneously. 50 is conservative for a
// SQL Express target (which caps at thousands of concurrent
// connections).
const MSSQL_POOL_MAX = Math.max(2, Number(process.env.MSSQL_POOL_MAX) || 50);

// ── Kysely + MssqlDialect setup ──────────────────────────────────────
// The dialect uses two libraries:
//   * tedious — the actual SQL Server wire protocol implementation
//   * tarn    — generic connection pooling
// Both are passed in factory-style so Kysely can manage them.
//
// HMR safety: in dev, Next.js's hot reload re-evaluates this module
// every time a transitive import changes. Without the globalThis
// guard, each reload constructs a NEW Kysely with a NEW tarn pool
// while the previous pool's connections stay open — within an hour of
// editing we'd see 40+ ghost connections to SQL Server even though
// our `max: 50` limit is per-instance. Pinning the singleton on
// globalThis (same pattern as lib/cronDaemon.ts) makes every reload
// reuse the existing pool.
const G = globalThis as unknown as { __hanaKyselyDb?: Kysely<Database> };

export const db: Kysely<Database> =
  G.__hanaKyselyDb ??
  (G.__hanaKyselyDb = new Kysely<Database>({
    dialect: new MssqlDialect({
      tarn: {
        ...tarn,
        options: {
          min: 0,
          max: MSSQL_POOL_MAX,
          // Reap idle connections after 30s — keeps the pool small during
          // overnight quiet periods.
          idleTimeoutMillis: 30_000,
        },
      },
      tedious: {
        ...tedious,
        connectionFactory: () =>
          new tedious.Connection({
            server: MSSQL_SERVER,
            authentication: MSSQL_USER && MSSQL_PASSWORD
              ? {
                  type: "default",
                  options: { userName: MSSQL_USER, password: MSSQL_PASSWORD },
                }
              : { type: "ntlm", options: { domain: "", userName: "", password: "" } },
            options: {
              database: MSSQL_DATABASE,
              port: MSSQL_INSTANCE ? undefined : MSSQL_PORT,
              instanceName: MSSQL_INSTANCE,
              // Encrypt traffic. trustServerCertificate=true skips chain
              // validation — fine for self-signed local dev certs.
              encrypt: true,
              trustServerCertificate: MSSQL_TRUST_CERT,
              // Match the millisecond precision of our DATETIME2(3) columns.
              useUTC: true,
              // Larger packet size = faster bulk reads.
              packetSize: 16384,
              // Per-request timeout. Default tedious value is 15s, which
              // is too short for one-off index builds and bulk migrations.
              requestTimeout: MSSQL_REQUEST_TIMEOUT_MS,
              // Initial connection timeout — see comment above the
              // MSSQL_CONNECT_TIMEOUT_MS declaration for why 15s isn't
              // enough on named instances under load.
              connectTimeout: MSSQL_CONNECT_TIMEOUT_MS,
            },
          }),
      },
    }),
    // Plugins applied in order. The Date→ISO converter runs on every
    // result row so consumer code sees the same string-shaped timestamps
    // it always saw under Supabase.
    plugins: [new DateToIsoStringPlugin()],
    // Log slow queries — set DB_LOG=1 to also see fast ones during dev.
    log:
      process.env.DB_LOG === "1"
        ? ["query", "error"]
        : (event) => {
            if (event.level === "error") {
              console.error("[db]", event.error);
            } else if (
              event.level === "query" &&
              event.queryDurationMillis > 1_000
            ) {
              console.warn(
                `[db] slow query (${Math.round(event.queryDurationMillis)}ms):`,
                event.query.sql.slice(0, 200)
              );
            }
          },
  }));

/**
 * Graceful shutdown — drains the pool and closes connections.
 * Call from the cron daemon's exit handler and from one-shot scripts.
 */
export async function closeDb(): Promise<void> {
  await db.destroy();
}
