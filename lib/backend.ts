/**
 * Backend selection — Supabase (default) vs MSSQL (feature-flagged).
 *
 * Phase 1 keeps Supabase as the source of truth and lets you flip the
 * MSSQL path on per-environment via:
 *
 *   USE_MSSQL=1     # in .env.local — switches data services to MSSQL
 *
 * Implementation pattern: each service file lives twice — the original
 * `foo.ts` (Supabase) and the new `foo.mssql.ts` (Kysely+MSSQL). Both
 * export the same function names and signatures. Pages and API routes
 * import from a thin barrel like:
 *
 *   import { listWebsites } from "@/services/websites";
 *
 * That import is rewritten by the harness module below — when
 * USE_MSSQL=1, it forwards to `services/websites.mssql` instead.
 *
 * Why a runtime flag rather than a build-time codemod:
 *   - Lets you test ONE page at a time on MSSQL without rebuilding
 *   - Easy rollback (unset env var, restart)
 *   - Phase 2/3 can use the same gating for Auth/Storage swaps
 */

/**
 * `true` when the env var requests the MSSQL backend. Read once at
 * module load — flipping mid-process isn't supported (you'd have to
 * restart the daemon / Next.js server).
 */
export const USE_MSSQL =
  (process.env.USE_MSSQL ?? "0").toLowerCase() === "1" ||
  (process.env.USE_MSSQL ?? "").toLowerCase() === "true";

/**
 * Helpful debug log on first import — confirms which backend is active
 * the moment the process boots, so you don't have to wonder.
 */
if (process.env.NODE_ENV !== "production") {
  console.log(
    `[backend] data-access using ${USE_MSSQL ? "MSSQL (Kysely)" : "Supabase (PostgREST)"}`
  );
}

/**
 * Pick between two implementations at module-load time. Returns the
 * Supabase version unless USE_MSSQL is set. Use this from a service
 * barrel to forward calls:
 *
 *   import * as supa from "./websites.supabase";
 *   import * as mssql from "./websites.mssql";
 *   export const listWebsites = pickImpl(supa.listWebsites, mssql.listWebsites);
 */
export function pickImpl<T>(supabase: T, mssql: T): T {
  return USE_MSSQL ? mssql : supabase;
}
