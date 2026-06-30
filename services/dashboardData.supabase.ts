/**
 * Supabase impl of the dashboard's page-level queries.
 *
 * These are the bits app/dashboard/page.tsx and friends used to do
 * inline via `sb.from(...)`. Extracting them into a service:
 *   1. Lets us route them through the USE_MSSQL backend selector
 *      via the dashboardData.ts barrel.
 *   2. Concentrates the dashboard's data shape in one file, easier
 *      to evolve as the page grows.
 *   3. Keeps the page itself almost-pure JSX with one batched data
 *      fetch up top.
 *
 * No new behaviour vs. the inline code — just relocation.
 */
import { createClient } from "@/lib/supabase/server";
import { pgError } from "@/lib/utils";

export interface DownRoute {
  id: string;
  website_id: string;
  path: string;
  is_active: boolean;
  last_checked_at: string | null;
  last_status: "UP" | "DOWN" | null;
  created_at: string;
}

export interface MinimalAlert {
  route_id: string;
  created_at: string;
}

export interface MinimalRoute {
  id: string;
  website_id: string;
  path: string;
}

export interface LatestCheckRow {
  website_id: string;
  last_checked_at: string;
}

/** All routes currently flagged DOWN (and active). */
export async function getDownRoutes(): Promise<DownRoute[]> {
  const sb = await createClient();
  const { data, error } = await sb
    .from("routes")
    .select("*")
    .eq("is_active", true)
    .eq("last_status", "DOWN");
  if (error) throw pgError(error, "getDownRoutes");
  return (data ?? []) as DownRoute[];
}

/** Most-recent DOWN alerts, capped. */
export async function getRecentDownAlerts(
  limit = 500
): Promise<MinimalAlert[]> {
  const sb = await createClient();
  const { data, error } = await sb
    .from("alerts")
    .select("route_id, created_at")
    .eq("type", "DOWN")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw pgError(error, "getRecentDownAlerts");
  return data ?? [];
}

/** Most-recent RECOVERED alerts since a cutoff, capped. */
export async function getRecentRecoveredAlerts(
  sinceIso: string,
  limit = 500
): Promise<MinimalAlert[]> {
  const sb = await createClient();
  const { data, error } = await sb
    .from("alerts")
    .select("route_id, created_at")
    .eq("type", "RECOVERED")
    .gte("created_at", sinceIso)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw pgError(error, "getRecentRecoveredAlerts");
  return data ?? [];
}

/**
 * Routes by id list — used to map alert.route_id → site/path on the
 * dashboard's "Recent alerts" panel. Pass the bounded list of ids
 * collected from the alerts you just fetched.
 */
export async function getRoutesByIds(
  routeIds: string[]
): Promise<MinimalRoute[]> {
  if (routeIds.length === 0) return [];
  const sb = await createClient();
  const { data, error } = await sb
    .from("routes")
    .select("id, website_id, path")
    .in("id", routeIds);
  if (error) throw pgError(error, "getRoutesByIds");
  return data ?? [];
}

/**
 * Per-website MAX(last_checked_at). Single-query aggregate via the
 * `latest_check_by_website` RPC (migration 021). Returns at most one
 * row per active website with at least one checked route.
 */
export async function getLatestCheckByWebsite(): Promise<LatestCheckRow[]> {
  const sb = await createClient();
  const { data, error } = await sb.rpc("latest_check_by_website");
  if (error) throw pgError(error, "getLatestCheckByWebsite");
  return (data ?? []) as LatestCheckRow[];
}

export interface HourlyUptimeRow {
  hour_start: string;
  up_count: number;
  down_count: number;
  avg_response_ms: number;
}

/**
 * 24 hourly buckets of UP/DOWN counts + avg response_ms for a website.
 * Powers the "Last 24 hours" bar chart on the website detail page.
 */
export async function getHourlyUptimeForWebsite(
  websiteId: string
): Promise<HourlyUptimeRow[]> {
  const sb = await createClient();
  const { data, error } = await sb.rpc("hourly_uptime_for_website", {
    p_website_id: websiteId,
  });
  if (error) throw pgError(error, "getHourlyUptimeForWebsite");
  return (data ?? []) as HourlyUptimeRow[];
}

export interface NameOnlyWebsite {
  id: string;
  name: string;
}

/** Tiny website list — name + id only. Used by the Logs page. */
export async function listWebsiteNames(): Promise<NameOnlyWebsite[]> {
  const sb = await createClient();
  const { data, error } = await sb.from("websites").select("id, name");
  if (error) throw pgError(error, "listWebsiteNames");
  return data ?? [];
}

export interface NameAndUrlWebsite extends NameOnlyWebsite {
  base_url: string;
}

/** Tiny website list — name + base_url + id. Used by the Alerts page. */
export async function listWebsiteNamesAndUrls(): Promise<
  NameAndUrlWebsite[]
> {
  const sb = await createClient();
  const { data, error } = await sb
    .from("websites")
    .select("id, name, base_url");
  if (error) throw pgError(error, "listWebsiteNamesAndUrls");
  return data ?? [];
}

// ── Paginated list queries (logs / alerts pages) ─────────────────────

import type { MonitoringLog, Alert, CheckStatus } from "@/types/database";

export interface ListLogsOptions {
  /** "UP" | "DOWN" or undefined for any. */
  status?: CheckStatus | string;
  /** Optional explicit route_id allowlist (post-keyword-search). */
  routeIds?: string[];
  /** Lookback window in days (default 30). */
  lookbackDays?: number;
  /** Page index, 1-based. */
  page: number;
  /** Page size — number of rows per page. */
  pageSize: number;
}

export interface ListLogsResult {
  rows: MonitoringLog[];
  /** Estimated total count (planner reltuples on Postgres / sys.dm
   *  on MSSQL — fast but approximate). */
  total: number;
}

/**
 * Paginated `monitoring_logs` query for the /dashboard/logs page.
 * Always bounded to the last `lookbackDays` (default 30) so the
 * planner has a hard ceiling on rows even without an index hit.
 */
export async function listLogsPage(
  opts: ListLogsOptions
): Promise<ListLogsResult> {
  const sb = await createClient();
  const lookbackDays = opts.lookbackDays ?? 30;
  const lookbackIso = new Date(
    Date.now() - lookbackDays * 24 * 60 * 60 * 1000
  ).toISOString();

  let query = sb
    .from("monitoring_logs")
    .select("*", { count: "estimated" })
    .gte("checked_at", lookbackIso)
    .order("checked_at", { ascending: false });

  if (opts.status === "UP" || opts.status === "DOWN") {
    query = query.eq("status", opts.status);
  }
  if (opts.routeIds !== undefined) {
    if (opts.routeIds.length === 0) {
      return { rows: [], total: 0 };
    }
    query = query.in("route_id", opts.routeIds);
  }

  const from = (opts.page - 1) * opts.pageSize;
  const to = from + opts.pageSize - 1;
  const { data, count, error } = await query.range(from, to);
  if (error) throw pgError(error, "listLogsPage");

  return {
    rows: (data ?? []) as MonitoringLog[],
    total: count ?? 0,
  };
}

export interface ListAlertsResult {
  rows: Alert[];
  total: number;
}

/**
 * Paginated `alerts` query for the /dashboard/alerts page. Newest first,
 * estimated count for fast pagination on big tables.
 */
export async function listAlertsPage(
  page: number,
  pageSize: number
): Promise<ListAlertsResult> {
  const sb = await createClient();
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  const { data, count, error } = await sb
    .from("alerts")
    .select("*", { count: "estimated" })
    .order("created_at", { ascending: false })
    .range(from, to);
  if (error) throw pgError(error, "listAlertsPage");
  return {
    rows: (data ?? []) as Alert[],
    total: count ?? 0,
  };
}

export interface RouteIdMatch {
  id: string;
  path: string;
  website_id: string;
}

/**
 * Page through all routes matching a keyword (against site name OR
 * route path). Caps at `idCap * 4` rows scanned, returns up to
 * `idCap` matches. Used by the /dashboard/logs page's keyword filter.
 */
export async function searchRoutesForKeyword(
  keyword: string,
  matchedSiteIds: Set<string>,
  idCap: number
): Promise<{ ids: string[]; truncated: boolean }> {
  const sb = await createClient();
  const q = keyword.toLowerCase();
  const matches: RouteIdMatch[] = [];
  const PAGE = 1000;
  for (let offset = 0; ; offset += PAGE) {
    const { data: chunk, error } = await sb
      .from("routes")
      .select("id, path, website_id")
      .range(offset, offset + PAGE - 1);
    if (error) throw pgError(error, "searchRoutesForKeyword");
    if (!chunk || chunk.length === 0) break;
    for (const r of chunk) {
      if (matchedSiteIds.has(r.website_id) || r.path.toLowerCase().includes(q)) {
        matches.push(r);
      }
    }
    if (chunk.length < PAGE) break;
    if (matches.length >= idCap * 4) break;
  }
  return {
    ids: matches.slice(0, idCap).map((r) => r.id),
    truncated: matches.length > idCap,
  };
}

/**
 * All route IDs belonging to a single website. Paginated for Supabase
 * (1000-row response cap) — MSSQL pulls them in one shot.
 */
export async function listRouteIdsForWebsite(
  websiteId: string
): Promise<string[]> {
  const sb = await createClient();
  const PAGE_SIZE = 1000;
  const ids: string[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data: chunk, error } = await sb
      .from("routes")
      .select("id")
      .eq("website_id", websiteId)
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) throw pgError(error, "listRouteIdsForWebsite");
    if (!chunk || chunk.length === 0) break;
    for (const r of chunk) ids.push(r.id);
    if (chunk.length < PAGE_SIZE) break;
  }
  return ids;
}

export interface ListAlertsForExportOptions {
  types: ("DOWN" | "RECOVERED")[];
  sinceIso: string | null;
  routeIdFilter: string[] | null;
  limit: number;
}

/**
 * Filtered alerts for the export endpoint. Newest first, hard-capped
 * at `limit`. Optional time-window and route-set filters.
 */
export async function listAlertsForExport(
  opts: ListAlertsForExportOptions
): Promise<Alert[]> {
  const sb = await createClient();
  let q = sb
    .from("alerts")
    .select("*")
    .in("type", opts.types)
    .order("created_at", { ascending: false })
    .limit(opts.limit);
  if (opts.sinceIso) q = q.gte("created_at", opts.sinceIso);
  if (opts.routeIdFilter) q = q.in("route_id", opts.routeIdFilter);
  const { data, error } = await q;
  if (error) throw pgError(error, "listAlertsForExport");
  return (data ?? []) as Alert[];
}

export interface AlertContextLog {
  route_id: string;
  status: string;
  status_code: number | null;
  response_ms: number | null;
  error_message: string | null;
  checked_at: string;
}

/**
 * Fetch monitoring_log rows for a set of routes within a bounded
 * time window, ordered by checked_at ascending. Used by the alerts
 * page to attach the exact UP/DOWN observation to each alert.
 *
 * Returns at most ~25K rows; the caller is expected to constrain
 * the window itself (the alerts page narrows to ±a few minutes
 * around the page's alerts).
 */
export async function getMonitoringLogsForRoutesInWindow(
  routeIds: string[],
  windowStartIso: string,
  windowEndIso: string
): Promise<AlertContextLog[]> {
  if (routeIds.length === 0) return [];
  const sb = await createClient();
  const { data, error } = await sb
    .from("monitoring_logs")
    .select("route_id, status, status_code, response_ms, error_message, checked_at")
    .in("route_id", routeIds)
    .gte("checked_at", windowStartIso)
    .lte("checked_at", windowEndIso)
    .order("checked_at", { ascending: true });
  if (error) throw pgError(error, "getMonitoringLogsForRoutesInWindow");
  return (data ?? []) as AlertContextLog[];
}
