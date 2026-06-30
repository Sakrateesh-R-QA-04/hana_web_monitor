import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { fetchSitemapPaths } from "@/services/sitemap";
import { pgError } from "@/lib/utils";
import type { Route, RouteUptimeStats, MonitoringLog, Alert } from "@/types/database";

/**
 * Backend-aware auth gate — picks Supabase Auth or NextAuth via the
 * AUTH_BACKEND env var. Still returns a Supabase client because this
 * is the .supabase impl and the data calls below all need it.
 */
async function requireUserId(): Promise<{
  sb: Awaited<ReturnType<typeof createClient>>;
  userId: string;
}> {
  const { requireAuthUser } = await import("@/lib/auth");
  const user = await requireAuthUser();
  const sb = await createClient();
  return { sb, userId: user.id };
}

/**
 * Existence check — returns the website row or throws 404. Authorization is
 * RLS-enforced (any authenticated user can see any website in this internal
 * tool); the previous user_id ownership check has been removed.
 */
async function requireWebsite(websiteId: string) {
  const { sb, userId } = await requireUserId();
  const { data: website, error } = await sb
    .from("websites")
    .select("*")
    .eq("id", websiteId)
    .maybeSingle();
  if (error) throw error;
  if (!website) throw new Error("NotFound");
  return { sb, userId, website };
}

export async function listRoutes(websiteId: string): Promise<Route[]> {
  const { sb } = await requireWebsite(websiteId);
  const { data, error } = await sb
    .from("routes")
    .select("*")
    .eq("website_id", websiteId)
    .order("path", { ascending: true });
  if (error) throw pgError(error, "listRoutes");
  return data ?? [];
}

export async function getRoute(id: string): Promise<Route | null> {
  const { sb } = await requireUserId();
  const { data, error } = await sb.from("routes").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  return data;
}

export async function addRoute(websiteId: string, path: string): Promise<Route> {
  const { sb } = await requireWebsite(websiteId);
  const clean = path.startsWith("/") ? path : `/${path}`;
  const { data, error } = await sb
    .from("routes")
    .insert({ website_id: websiteId, path: clean, is_active: true })
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

export async function updateRoute(
  id: string,
  patch: Partial<Pick<Route, "is_active" | "path">>
): Promise<Route> {
  const { sb } = await requireUserId();
  const { data, error } = await sb
    .from("routes")
    .update(patch)
    .eq("id", id)
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

export async function deleteRoute(id: string): Promise<void> {
  const { sb } = await requireUserId();
  const { error } = await sb.from("routes").delete().eq("id", id);
  if (error) throw error;
}

export async function getRouteStats(websiteId: string): Promise<RouteUptimeStats[]> {
  const { sb } = await requireWebsite(websiteId);
  // Prefer the parameterised RPC (migration 015) — it bakes the website_id
  // into the WHERE clause so only this site's logs are aggregated. The view
  // path post-filters and on multi-site installs the unfiltered GROUP BY
  // pushes past the 8s statement_timeout (Postgres 57014).
  //
  // Fall back to the view (with a route_id IN (...) prefilter to dodge the
  // same timeout) if the RPC isn't deployed yet — keeps the page working
  // through the migration gap.
  const rpc = await sb.rpc("route_stats_for_website", {
    p_website_id: websiteId,
  });
  if (!rpc.error) return (rpc.data ?? []) as RouteUptimeStats[];

  // PGRST202 = "Could not find the function ... in the schema cache".
  const code = (rpc.error as { code?: string }).code;
  if (code !== "PGRST202") throw pgError(rpc.error, "route_stats_for_website");

  // Fallback path: fetch this site's route_ids first, then read the view
  // filtered by route_id IN (...). The IN-list lets the planner prune the
  // monitoring_logs scan even though the view itself does a global GROUP BY.
  const { data: routes, error: routesErr } = await sb
    .from("routes")
    .select("id")
    .eq("website_id", websiteId);
  if (routesErr) throw pgError(routesErr, "getRouteStats:routes");
  const ids = (routes ?? []).map((r) => r.id);
  if (ids.length === 0) return [];

  const { data, error } = await sb
    .from("route_uptime_stats")
    .select("*")
    .in("route_id", ids);
  if (error) throw pgError(error, "getRouteStats:view");
  return (data ?? []) as RouteUptimeStats[];
}

export async function getRouteLogs(routeId: string, limit = 200): Promise<MonitoringLog[]> {
  const { sb } = await requireUserId();
  const { data, error } = await sb
    .from("monitoring_logs")
    .select("*")
    .eq("route_id", routeId)
    .order("checked_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data ?? [];
}

export async function getRouteAlerts(routeId: string, limit = 50): Promise<Alert[]> {
  const { sb } = await requireUserId();
  const { data, error } = await sb
    .from("alerts")
    .select("*")
    .eq("route_id", routeId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data ?? [];
}

export async function getLastDowntimeForRoute(routeId: string): Promise<string | null> {
  const { sb } = await requireUserId();
  const { data } = await sb
    .from("monitoring_logs")
    .select("checked_at")
    .eq("route_id", routeId)
    .eq("status", "DOWN")
    .order("checked_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data?.checked_at ?? null;
}

// ----------------------------------------------------------
// Sitemap sync
// ----------------------------------------------------------

export interface SyncSitemapResult {
  sitemapUrl: string;
  discovered: number;
  inserted: number;
  skipped: number;
  truncated: boolean;
  lastSyncedAt: string;
}

/**
 * Fetch the website's sitemap, parse it, and upsert routes.
 * Existing routes are preserved; only new paths are inserted.
 *
 * Always records the attempt time in `websites.last_synced_at` (even if zero
 * routes were discovered) so the dashboard reflects the most recent try.
 */

/**
 * "Re-check now" — reset last_checked_at to NULL on every active
 * route belonging to a website. The monitor sweep sorts due routes
 * with NULL last_checked_at first, so this puts the site at the front
 * of the next tick's queue. Returns the count of rows updated.
 */
export async function requeueRoutesForRecheck(
  websiteId: string
): Promise<number> {
  const { sb } = await requireUserId();
  const { data, error } = await sb
    .from("routes")
    .update({ last_checked_at: null })
    .eq("website_id", websiteId)
    .eq("is_active", true)
    .select("id");
  if (error) throw pgError(error, "requeueRoutesForRecheck");
  return data?.length ?? 0;
}

export async function syncSitemap(websiteId: string): Promise<SyncSitemapResult> {
  const { sb, website } = await requireWebsite(websiteId);

  // Manual sync ignores any cached ETag/Last-Modified — the user explicitly
  // asked for a fresh pull, so we want a full body even when nothing on
  // the wire has changed.
  const result = await fetchSitemapPaths(
    website.base_url,
    website.sitemap_url ?? undefined
  );

  // Paginate the existing-routes fetch — Supabase's 1000-row cap would
  // otherwise drop rows past the first 1000 for huge sites, causing them
  // to be re-inserted as duplicates on the next sync.
  const PAGE_SIZE = 1000;
  const existing: Array<{ id: string; path: string; is_active: boolean }> = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data: chunk, error: existErr } = await sb
      .from("routes")
      .select("id, path, is_active")
      .eq("website_id", websiteId)
      .range(offset, offset + PAGE_SIZE - 1);
    if (existErr) throw existErr;
    if (!chunk || chunk.length === 0) break;
    existing.push(...chunk);
    if (chunk.length < PAGE_SIZE) break;
  }

  const sitemapSet = new Set(result.paths);
  const existingByPath = new Map(existing.map((r) => [r.path, r]));

  // New paths → insert as active.
  const toInsert = result.paths
    .filter((p) => !existingByPath.has(p))
    .map((path) => ({ website_id: websiteId, path, is_active: true }));

  // Active routes no longer in the sitemap → deactivate (keep the row so
  // monitoring_logs FKs stay intact). Manually-paused routes don't get
  // touched here either way.
  const toDeactivate = (existing ?? []).filter(
    (r) => r.is_active && !sitemapSet.has(r.path)
  );

  if (toInsert.length > 0) {
    const { error } = await sb.from("routes").insert(toInsert);
    if (error) throw error;
  }
  if (toDeactivate.length > 0) {
    const { error } = await sb
      .from("routes")
      .update({ is_active: false })
      .in(
        "id",
        toDeactivate.map((r) => r.id)
      );
    if (error) throw error;
  }

  const lastSyncedAt = new Date().toISOString();
  const { error: updErr } = await sb
    .from("websites")
    .update({
      sitemap_url: result.sitemapUrl,
      last_synced_at: lastSyncedAt,
      sitemap_etag: result.etag ?? null,
      sitemap_last_modified: result.lastModified ?? null,
      sitemap_last_status: "ok",
      sitemap_last_error: null,
      sitemap_last_diff: {
        at: lastSyncedAt,
        added: toInsert.map((r) => r.path),
        deactivated: toDeactivate.map((r) => r.path),
        reactivated: [],
        total: result.total,
        truncated: result.truncated,
      },
    })
    .eq("id", websiteId);
  if (updErr) {
    // Surface the error rather than silently leaving last_synced_at stale.
    throw new Error(`Failed to record sync timestamp: ${updErr.message}`);
  }

  return {
    sitemapUrl: result.sitemapUrl,
    discovered: result.paths.length,
    inserted: toInsert.length,
    skipped: result.paths.length - toInsert.length,
    truncated: result.truncated,
    lastSyncedAt,
  };
}
