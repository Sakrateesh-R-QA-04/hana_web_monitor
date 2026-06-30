/**
 * MSSQL implementation of the routes service — second translation
 * template alongside services/websites.mssql.ts.
 *
 * Mirrors `services/routes.ts` (the Supabase version) line-for-line.
 * The patterns illustrated here that you'll need for other services:
 *
 *   1. Selecting from a table with WHERE + ORDER BY
 *   2. INSERT with OUTPUT INSERTED.* to return the new row
 *   3. UPDATE with OUTPUT INSERTED.* to confirm the row was hit
 *   4. DELETE
 *   5. Calling a stored procedure (route_stats_for_website RPC)
 *   6. Reading from a VIEW (route_uptime_stats) via raw sql
 *   7. Paginating large WHERE-IN sets (the .in("id", ids) pattern)
 *   8. Updating a row with computed JSON column data (sitemap diff
 *      split between dbo.hwm_sitemap_diffs history + a counts-only summary
 *      on dbo.hwm_websites — see migration 010)
 *
 * Auth: Phase 1 keeps Supabase Auth as-is; only data-access calls have
 * moved to Kysely. Phase 2 will replace `requireUserId` with NextAuth.
 */
import { redirect } from "next/navigation";
import { sql } from "kysely";
import { fetchSitemapPaths } from "@/services/sitemap";
import { db } from "@/db";
import { stringifyJson, parseJson } from "@/db/json";
import { pgError } from "@/lib/utils";
import type { Selectable } from "kysely";
import type {
  RoutesTable,
  WebsitesTable,
  MonitoringLogsTable,
  AlertsTable,
} from "@/db/schema";

// ── Domain types ─────────────────────────────────────────────────────
// We export the same names callers already use, just sourced from
// Kysely's inferred row shapes instead of types/database.ts.
export type Route = Selectable<RoutesTable>;
export type Website = Selectable<WebsitesTable>;
export type MonitoringLog = Selectable<MonitoringLogsTable>;
export type Alert = Selectable<AlertsTable>;

export type RouteUptimeStats = {
  route_id: string;
  website_id: string;
  user_id: string;
  uptime_24h: number;
  avg_response_ms_24h: number;
  checks_24h: number;
  up_checks_24h: number;
};

// ── Auth helpers ─────────────────────────────────────────────────────
// Backend-aware auth via lib/auth.ts (Supabase or NextAuth).
async function requireUserId(): Promise<{ userId: string }> {
  const { requireAuthUser } = await import("@/lib/auth");
  const user = await requireAuthUser();
  return { userId: user.id };
}

/**
 * Existence check + auth — returns the website row or throws NotFound.
 * Authorization is shared-access (any authenticated user); we just
 * confirm the website exists.
 */
async function requireWebsite(
  websiteId: string
): Promise<{ userId: string; website: Website }> {
  const { userId } = await requireUserId();
  try {
    const website = await db
      .selectFrom("hwm_websites")
      .selectAll()
      .where("id", "=", websiteId)
      .executeTakeFirst();
    if (!website) throw new Error("NotFound");
    // Timestamps already serialized to ISO strings by the
    // DateToIsoStringPlugin registered on the db instance.
    return { userId, website };
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "requireWebsite"
    );
  }
}

// ── Routes CRUD ──────────────────────────────────────────────────────

export async function listRoutes(websiteId: string): Promise<Route[]> {
  await requireWebsite(websiteId);
  try {
    return await db
      .selectFrom("hwm_routes")
      .selectAll()
      .where("website_id", "=", websiteId)
      .orderBy("path", "asc")
      .execute();
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "listRoutes"
    );
  }
}

export async function getRoute(id: string): Promise<Route | null> {
  await requireUserId();
  try {
    const row = await db
      .selectFrom("hwm_routes")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirst();
    return row ?? null;
  } catch (error) {
    throw pgError(error as { code?: string; message?: string }, "getRoute");
  }
}

export async function addRoute(
  websiteId: string,
  path: string
): Promise<Route> {
  await requireWebsite(websiteId);
  const clean = path.startsWith("/") ? path : `/${path}`;
  try {
    // INSERT with OUTPUT INSERTED.* is the MSSQL equivalent of Postgres
    // RETURNING. We list each output column explicitly so Kysely keeps
    // the result row fully typed.
    const inserted = await db
      .insertInto("hwm_routes")
      .values({
        website_id: websiteId,
        path: clean,
        is_active: true,
      })
      .output([
        "inserted.id",
        "inserted.website_id",
        "inserted.path",
        "inserted.is_active",
        "inserted.last_checked_at",
        "inserted.last_status",
        "inserted.created_at",
      ])
      .executeTakeFirstOrThrow();
    return inserted;
  } catch (error) {
    throw pgError(error as { code?: string; message?: string }, "addRoute");
  }
}

export async function updateRoute(
  id: string,
  patch: Partial<Pick<Route, "is_active" | "path">>
): Promise<Route> {
  await requireUserId();
  try {
    // UPDATE ... OUTPUT INSERTED.* returns the post-update row in one
    // round-trip. If the row didn't exist, executeTakeFirstOrThrow
    // surfaces a "no rows" error which the caller can map to 404.
    const updated = await db
      .updateTable("hwm_routes")
      .set(patch)
      .where("id", "=", id)
      .output([
        "inserted.id",
        "inserted.website_id",
        "inserted.path",
        "inserted.is_active",
        "inserted.last_checked_at",
        "inserted.last_status",
        "inserted.created_at",
      ])
      .executeTakeFirstOrThrow();
    return updated;
  } catch (error) {
    throw pgError(error as { code?: string; message?: string }, "updateRoute");
  }
}

export async function deleteRoute(id: string): Promise<void> {
  await requireUserId();
  try {
    await db.deleteFrom("hwm_routes").where("id", "=", id).execute();
  } catch (error) {
    throw pgError(error as { code?: string; message?: string }, "deleteRoute");
  }
}

// ── Aggregates ───────────────────────────────────────────────────────

export async function getRouteStats(
  websiteId: string
): Promise<RouteUptimeStats[]> {
  await requireWebsite(websiteId);

  // Prefer the parameterised stored procedure (same RPC as Postgres).
  // EXEC dbo.route_stats_for_website @p_website_id = ...
  // Returns one row per route, server-side aggregated against logs.
  try {
    const rows = await sql<RouteUptimeStats>`
      EXEC dbo.route_stats_for_website @p_website_id = ${websiteId}
    `.execute(db);
    return rows.rows;
  } catch (error) {
    // If the stored procedure is missing (schema not fully applied),
    // fall back to reading the view directly with a route-id filter.
    // This mirrors the PGRST202 fallback in the Postgres version.
    const code = (error as { number?: number }).number;
    // 2812 = "Could not find stored procedure" in MSSQL
    if (code !== 2812) {
      throw pgError(
        error as { code?: string; message?: string },
        "route_stats_for_website"
      );
    }

    // Fallback — read the route_uptime_stats view directly.
    const routeIds = await db
      .selectFrom("hwm_routes")
      .select("id")
      .where("website_id", "=", websiteId)
      .execute();
    const ids = routeIds.map((r) => r.id);
    if (ids.length === 0) return [];

    const rows = await sql<RouteUptimeStats>`
      SELECT route_id, website_id, user_id, uptime_24h, avg_response_ms_24h,
             checks_24h, up_checks_24h
      FROM dbo.route_uptime_stats
      WHERE route_id IN (${sql.join(ids)})
    `.execute(db);
    return rows.rows;
  }
}

// ── Per-route reads ──────────────────────────────────────────────────

export async function getRouteLogs(
  routeId: string,
  limit = 200
): Promise<MonitoringLog[]> {
  await requireUserId();
  try {
    // For MSSQL: ORDER BY + OFFSET 0 + FETCH NEXT N ROWS ONLY
    return await db
      .selectFrom("hwm_monitoring_logs")
      .selectAll()
      .where("route_id", "=", routeId)
      .orderBy("checked_at", "desc")
      .offset(0)
      .fetch(limit)
      .execute();
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "getRouteLogs"
    );
  }
}

export async function getRouteAlerts(
  routeId: string,
  limit = 50
): Promise<Alert[]> {
  await requireUserId();
  try {
    return await db
      .selectFrom("hwm_alerts")
      .selectAll()
      .where("route_id", "=", routeId)
      .orderBy("created_at", "desc")
      .offset(0)
      .fetch(limit)
      .execute();
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "getRouteAlerts"
    );
  }
}

export async function getLastDowntimeForRoute(
  routeId: string
): Promise<string | null> {
  await requireUserId();
  try {
    const row = await db
      .selectFrom("hwm_monitoring_logs")
      .select("checked_at")
      .where("route_id", "=", routeId)
      .where("status", "=", "DOWN")
      .orderBy("checked_at", "desc")
      .offset(0)
      .fetch(1)
      .executeTakeFirst();
    return row?.checked_at ?? null;
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "getLastDowntimeForRoute"
    );
  }
}

/**
 * "Re-check now" — reset last_checked_at to NULL on every active route
 * belonging to a website. Uses OUTPUT INSERTED.id to get the affected
 * row count in one round-trip.
 */
export async function requeueRoutesForRecheck(
  websiteId: string
): Promise<number> {
  await requireUserId();
  try {
    const updated = await db
      .updateTable("hwm_routes")
      .set({ last_checked_at: null })
      .where("website_id", "=", websiteId)
      .where("is_active", "=", true)
      .output(["inserted.id"])
      .execute();
    return updated.length;
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "requeueRoutesForRecheck"
    );
  }
}

// ── Sitemap sync ─────────────────────────────────────────────────────

export interface SyncSitemapResult {
  sitemapUrl: string;
  discovered: number;
  inserted: number;
  skipped: number;
  truncated: boolean;
  lastSyncedAt: string;
}

/**
 * Fetch the website's sitemap, parse it, upsert routes, mark dropped
 * paths inactive, and stamp `websites.last_synced_at` regardless of
 * outcome. Same behaviour as the Supabase version, just the data-access
 * calls are now Kysely.
 */
export async function syncSitemap(
  websiteId: string
): Promise<SyncSitemapResult> {
  const { website } = await requireWebsite(websiteId);

  // Migration 011 — same cross-domain redirect guard as the auto-sync
  // path. User clicked "Sync sitemap" → don't silently sync against a
  // moved domain. If a redirect is pending awaiting confirmation, raise
  // it to the caller; the [Apply now] button in the UI is the override.
  const { processSiteRedirect } = await import("@/services/siteRedirect");
  const redirectOutcome = await processSiteRedirect(
    websiteId,
    website.base_url,
    website.interval_minutes
  );
  let syncBaseUrl = website.base_url;
  let syncSitemapUrl = website.sitemap_url;
  if (redirectOutcome.outcome === "pending") {
    throw new Error(
      `Redirect pending (${redirectOutcome.confirmationCount}/2) — base_url 301s to ${redirectOutcome.newBaseUrl}. Apply the redirect from the website detail page, then retry.`
    );
  }
  if (redirectOutcome.outcome === "applied") {
    syncBaseUrl = redirectOutcome.newBaseUrl;
    syncSitemapUrl = null;
  }

  const result = await fetchSitemapPaths(
    syncBaseUrl,
    syncSitemapUrl ?? undefined
  );

  // Migration 014 — apply user-defined exclusion rules to the
  // discovered paths before route reconciliation. Dropped URLs
  // never enter the routes table and never trigger Slack alerts.
  const { filterPathsByRules } = await import("@/services/exclusionRules");
  const filtered = await filterPathsByRules(
    websiteId,
    syncBaseUrl,
    result.paths
  );
  result.paths = filtered.kept;

  try {
    // MSSQL doesn't have the same 1000-row response cap as Supabase,
    // so we can fetch all the existing routes for this site in one go.
    const existing = await db
      .selectFrom("hwm_routes")
      .select(["id", "path", "is_active"])
      .where("website_id", "=", websiteId)
      .execute();

    const sitemapSet = new Set(result.paths);
    const existingByPath = new Map(existing.map((r) => [r.path, r]));

    const toInsert = result.paths
      .filter((p) => !existingByPath.has(p))
      .map((path) => ({ website_id: websiteId, path, is_active: true }));

    const toDeactivate = existing.filter(
      (r) => r.is_active && !sitemapSet.has(r.path)
    );

    // Insert new paths — Kysely's bulk insert; no need for OUTPUT
    // because the caller doesn't need the new row IDs.
    if (toInsert.length > 0) {
      await db.insertInto("hwm_routes").values(toInsert).execute();
    }
    if (toDeactivate.length > 0) {
      await db
        .updateTable("hwm_routes")
        .set({ is_active: false })
        .where(
          "id",
          "in",
          toDeactivate.map((r) => r.id)
        )
        .execute();
    }

    const lastSyncedAt = new Date();
    const lastSyncedIso = lastSyncedAt.toISOString();

    const addedPaths = toInsert.map((r) => r.path);
    const deactivatedPaths = toDeactivate.map((r) => r.path);

    // Migration 010: split the write (same pattern as sitemapSync).
    // Full URL arrays → dbo.hwm_sitemap_diffs; the website row only gets
    // the narrow summary. Removes the off-row LOB UPDATE that was
    // contending with monitor sweep writes.
    await db
      .insertInto("hwm_sitemap_diffs")
      .values({
        website_id: websiteId,
        diff_json: stringifyJson({
          at: lastSyncedIso,
          added: addedPaths,
          deactivated: deactivatedPaths,
          reactivated: [],
          total: result.total,
          truncated: result.truncated,
        }) as unknown as string,
      })
      .execute();

    await db
      .updateTable("hwm_websites")
      .set({
        sitemap_url: result.sitemapUrl,
        last_synced_at: lastSyncedAt,
        sitemap_etag: result.etag ?? null,
        sitemap_last_modified: result.lastModified ?? null,
        sitemap_last_status: "ok",
        sitemap_last_error: null,
        sitemap_last_diff_summary: stringifyJson({
          at: lastSyncedIso,
          added: addedPaths.length,
          deactivated: deactivatedPaths.length,
          reactivated: 0,
          total: result.total,
          truncated: result.truncated ? 1 : 0,
        }) as unknown as string | null,
        // updated_at is normally set by the trigger, but we touch it
        // here too so the column reflects this specific operation.
        updated_at: sql`SYSUTCDATETIME()`,
      })
      .where("id", "=", websiteId)
      .execute();

    return {
      sitemapUrl: result.sitemapUrl,
      discovered: result.paths.length,
      inserted: toInsert.length,
      skipped: result.paths.length - toInsert.length,
      truncated: result.truncated,
      lastSyncedAt: lastSyncedIso,
    };
  } catch (error) {
    throw new Error(
      `syncSitemap failed: ${
        (error as { message?: string }).message ?? String(error)
      }`
    );
  }
}

// Suppress unused-import warning — parseJson is here for callers that
// want to deserialize JSON columns when extending this file.
void parseJson;
