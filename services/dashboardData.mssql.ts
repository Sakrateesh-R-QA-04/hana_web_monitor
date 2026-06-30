/**
 * MSSQL impl of the dashboard's page-level queries — see
 * dashboardData.supabase.ts for the docstring/contract.
 */
import { sql } from "kysely";
import { db } from "@/db";
import { pgError } from "@/lib/utils";

// Re-export the same types so the barrel can re-export them once.
export type {
  DownRoute,
  MinimalAlert,
  MinimalRoute,
  LatestCheckRow,
  HourlyUptimeRow,
  NameOnlyWebsite,
  NameAndUrlWebsite,
  ListLogsOptions,
  ListLogsResult,
  ListAlertsResult,
  AlertContextLog,
  ListAlertsForExportOptions,
} from "./dashboardData.supabase";

import type {
  DownRoute,
  MinimalAlert,
  MinimalRoute,
  LatestCheckRow,
  HourlyUptimeRow,
  NameOnlyWebsite,
  NameAndUrlWebsite,
  ListLogsOptions,
  ListLogsResult,
  ListAlertsResult,
  AlertContextLog,
  ListAlertsForExportOptions,
} from "./dashboardData.supabase";

import type { MonitoringLog, Alert } from "@/types/database";

export async function getDownRoutes(): Promise<DownRoute[]> {
  try {
    return (await db
      .selectFrom("hwm_routes")
      .selectAll()
      .where("is_active", "=", true)
      .where("last_status", "=", "DOWN")
      .execute()) as DownRoute[];
  } catch (e) {
    throw pgError(e as { code?: string; message?: string }, "getDownRoutes");
  }
}

export async function getRecentDownAlerts(
  limit = 500
): Promise<MinimalAlert[]> {
  try {
    return await db
      .selectFrom("hwm_alerts")
      .select(["route_id", "created_at"])
      .where("type", "=", "DOWN")
      .orderBy("created_at", "desc")
      .offset(0)
      .fetch(limit)
      .execute();
  } catch (e) {
    throw pgError(
      e as { code?: string; message?: string },
      "getRecentDownAlerts"
    );
  }
}

export async function getRecentRecoveredAlerts(
  sinceIso: string,
  limit = 500
): Promise<MinimalAlert[]> {
  try {
    return await db
      .selectFrom("hwm_alerts")
      .select(["route_id", "created_at"])
      .where("type", "=", "RECOVERED")
      .where("created_at", ">=", sinceIso)
      .orderBy("created_at", "desc")
      .offset(0)
      .fetch(limit)
      .execute();
  } catch (e) {
    throw pgError(
      e as { code?: string; message?: string },
      "getRecentRecoveredAlerts"
    );
  }
}

export async function getRoutesByIds(
  routeIds: string[]
): Promise<MinimalRoute[]> {
  if (routeIds.length === 0) return [];
  try {
    return await db
      .selectFrom("hwm_routes")
      .select(["id", "website_id", "path"])
      .where("id", "in", routeIds)
      .execute();
  } catch (e) {
    throw pgError(e as { code?: string; message?: string }, "getRoutesByIds");
  }
}

/**
 * Per-website MAX(last_checked_at). Calls the same `latest_check_by_website`
 * stored procedure as the Supabase impl, just over the MSSQL EXEC syntax.
 */
export async function getLatestCheckByWebsite(): Promise<LatestCheckRow[]> {
  try {
    const rows = await sql<LatestCheckRow>`
      EXEC dbo.latest_check_by_website
    `.execute(db);
    return rows.rows;
  } catch (e) {
    throw pgError(
      e as { code?: string; message?: string },
      "getLatestCheckByWebsite"
    );
  }
}

export async function getHourlyUptimeForWebsite(
  websiteId: string
): Promise<HourlyUptimeRow[]> {
  try {
    const rows = await sql<HourlyUptimeRow>`
      EXEC dbo.hourly_uptime_for_website @p_website_id = ${websiteId}
    `.execute(db);
    return rows.rows;
  } catch (e) {
    throw pgError(
      e as { code?: string; message?: string },
      "getHourlyUptimeForWebsite"
    );
  }
}

export async function listWebsiteNames(): Promise<NameOnlyWebsite[]> {
  try {
    return await db
      .selectFrom("hwm_websites")
      .select(["id", "name"])
      .execute();
  } catch (e) {
    throw pgError(
      e as { code?: string; message?: string },
      "listWebsiteNames"
    );
  }
}

export async function listWebsiteNamesAndUrls(): Promise<
  NameAndUrlWebsite[]
> {
  try {
    return await db
      .selectFrom("hwm_websites")
      .select(["id", "name", "base_url"])
      .execute();
  } catch (e) {
    throw pgError(
      e as { code?: string; message?: string },
      "listWebsiteNamesAndUrls"
    );
  }
}

// ── Paginated list queries ────────────────────────────────────────────

/**
 * Paginated monitoring_logs query. Estimated count uses
 * sys.dm_db_partition_stats — fast (no full scan) but approximate.
 *
 * Why this is raw SQL with WITH (READUNCOMMITTED):
 *   The previous Kysely-generated query held shared (S) locks while
 *   paging through monitoring_logs and deadlocked against the monitor
 *   sweep's continuous INSERTs (~750 rows/min into the same table):
 *
 *     RequestError: Transaction (Process ID 58) was deadlocked on lock
 *     resources with another process and has been chosen as the
 *     deadlock victim. Rerun the transaction.
 *
 *   Same pattern migration 008 used to fix the route/website
 *   contention bug. Dirty reads are fine on a dashboard log table —
 *   the user is browsing history, not relying on transactional
 *   isolation. A row mid-INSERT might appear or disappear by a few
 *   milliseconds; nobody notices.
 */
export async function listLogsPage(
  opts: ListLogsOptions
): Promise<ListLogsResult> {
  const lookbackDays = opts.lookbackDays ?? 30;
  const lookbackIso = new Date(
    Date.now() - lookbackDays * 24 * 60 * 60 * 1000
  ).toISOString();

  if (opts.routeIds !== undefined && opts.routeIds.length === 0) {
    return { rows: [], total: 0 };
  }

  const statusFilter =
    opts.status === "UP" || opts.status === "DOWN" ? opts.status : null;
  const routeIds = opts.routeIds;
  const fromOffset = (opts.page - 1) * opts.pageSize;

  // Build the conditional WHERE clauses as RawBuilder fragments so the
  // sql template stays composable.
  const statusClause = statusFilter
    ? sql`AND status = ${statusFilter}`
    : sql``;
  const routeClause =
    routeIds && routeIds.length > 0
      ? sql`AND route_id IN (${sql.join(routeIds)})`
      : sql``;

  try {
    const result = await sql<MonitoringLog>`
      SELECT id, route_id, website_id, status, status_code, response_ms,
             error_message, probe_started_at, error_source, checked_at
      FROM dbo.hwm_monitoring_logs WITH (READUNCOMMITTED)
      WHERE checked_at >= ${lookbackIso}
      ${statusClause}
      ${routeClause}
      ORDER BY checked_at DESC
      OFFSET ${fromOffset} ROWS FETCH NEXT ${opts.pageSize} ROWS ONLY
    `.execute(db);

    // Estimated count from sys.dm_db_partition_stats — much faster than
    // SELECT COUNT(*) on a multi-million-row table.
    const totalRow = await sql<{ rows: number }>`
      SELECT SUM(p.rows) AS rows
      FROM sys.partitions p
      WHERE p.object_id = OBJECT_ID('dbo.hwm_monitoring_logs')
        AND p.index_id IN (0, 1)
    `.execute(db);
    return {
      rows: result.rows as unknown as MonitoringLog[],
      total: Number(totalRow.rows[0]?.rows ?? 0),
    };
  } catch (e) {
    throw pgError(e as { code?: string; message?: string }, "listLogsPage");
  }
}

/**
 * Paginated alerts query. Same NOLOCK pattern as listLogsPage above:
 * the alerts table receives a continuous trickle of INSERTs from the
 * monitor's fire-alert path, and an OFFSET-paged SELECT holding shared
 * locks can deadlock against them. Dirty reads are acceptable here for
 * the same reason — this is a history-browsing UI, not a transactional
 * read.
 */
export async function listAlertsPage(
  page: number,
  pageSize: number
): Promise<ListAlertsResult> {
  try {
    const fromOffset = (page - 1) * pageSize;
    const result = await sql<Alert>`
      SELECT *
      FROM dbo.hwm_alerts WITH (READUNCOMMITTED)
      ORDER BY created_at DESC
      OFFSET ${fromOffset} ROWS FETCH NEXT ${pageSize} ROWS ONLY
    `.execute(db);
    const totalRow = await sql<{ rows: number }>`
      SELECT SUM(p.rows) AS rows
      FROM sys.partitions p
      WHERE p.object_id = OBJECT_ID('dbo.hwm_alerts')
        AND p.index_id IN (0, 1)
    `.execute(db);
    return {
      rows: result.rows as unknown as Alert[],
      total: Number(totalRow.rows[0]?.rows ?? 0),
    };
  } catch (e) {
    throw pgError(e as { code?: string; message?: string }, "listAlertsPage");
  }
}

export async function searchRoutesForKeyword(
  keyword: string,
  matchedSiteIds: Set<string>,
  idCap: number
): Promise<{ ids: string[]; truncated: boolean }> {
  const q = keyword.toLowerCase();
  // Keyset (seek) pagination over the routes table.
  //
  // The previous implementation used OFFSET pagination
  // (`.offset(offset).fetch(PAGE)`), which forces SQL Server to scan
  // `OFFSET + PAGE` rows for every page. With 107k routes and PAGE=1000,
  // the last page reads ~108k rows just to return 1k — observed at
  // ~1.1s per page in the slow-query log. Every dashboard keyword
  // search re-ran that loop.
  //
  // Keyset pagination uses the clustered PK to seek directly to the
  // next 1000 rows: `WHERE id > @lastId ORDER BY id ASC FETCH NEXT
  // 1000`. Each page is O(PAGE) regardless of position. `id` is a
  // uniqueidentifier whose byte-order is stable, so iterating with
  // `>` walks the clustered index without skipping or duplicating.
  const matches: { id: string; path: string; website_id: string }[] = [];
  const PAGE = 1000;
  let lastId: string | null = null;
  for (;;) {
    let chunk: { id: string; path: string; website_id: string }[] = [];
    try {
      const base = db.selectFrom("hwm_routes").select(["id", "path", "website_id"]);
      const filtered = lastId === null ? base : base.where("id", ">", lastId);
      chunk = await filtered
        .orderBy("id", "asc")
        .offset(0)
        .fetch(PAGE)
        .execute();
    } catch (e) {
      throw pgError(
        e as { code?: string; message?: string },
        "searchRoutesForKeyword"
      );
    }
    if (chunk.length === 0) break;
    for (const r of chunk) {
      if (matchedSiteIds.has(r.website_id) || r.path.toLowerCase().includes(q)) {
        matches.push(r);
      }
    }
    lastId = chunk[chunk.length - 1].id;
    if (chunk.length < PAGE) break;
    if (matches.length >= idCap * 4) break;
  }
  return {
    ids: matches.slice(0, idCap).map((r) => r.id),
    truncated: matches.length > idCap,
  };
}

/**
 * Bounded monitoring_logs read for the alerts page's alert-context
 * stitching. See dashboardData.supabase.ts for the contract.
 */
export async function getMonitoringLogsForRoutesInWindow(
  routeIds: string[],
  windowStartIso: string,
  windowEndIso: string
): Promise<AlertContextLog[]> {
  if (routeIds.length === 0) return [];
  try {
    const rows = await db
      .selectFrom("hwm_monitoring_logs")
      .select([
        "route_id",
        "status",
        "status_code",
        "response_ms",
        "error_message",
        "checked_at",
      ])
      .where("route_id", "in", routeIds)
      .where("checked_at", ">=", windowStartIso)
      .where("checked_at", "<=", windowEndIso)
      .orderBy("checked_at", "asc")
      .execute();
    return rows as AlertContextLog[];
  } catch (e) {
    throw pgError(
      e as { code?: string; message?: string },
      "getMonitoringLogsForRoutesInWindow"
    );
  }
}

/**
 * All route IDs for a website. MSSQL has no 1000-row response cap, so
 * a single SELECT works.
 */
export async function listRouteIdsForWebsite(
  websiteId: string
): Promise<string[]> {
  try {
    const rows = await db
      .selectFrom("hwm_routes")
      .select(["id"])
      .where("website_id", "=", websiteId)
      .execute();
    return rows.map((r) => r.id);
  } catch (e) {
    throw pgError(
      e as { code?: string; message?: string },
      "listRouteIdsForWebsite"
    );
  }
}

/**
 * Filtered alerts for the export endpoint. MSSQL `.offset(0).fetch(N)`
 * with mandatory ORDER BY — `.limit()` is unreliable on Kysely 0.27.6.
 */
export async function listAlertsForExport(
  opts: ListAlertsForExportOptions
): Promise<Alert[]> {
  try {
    let q = db
      .selectFrom("hwm_alerts")
      .selectAll()
      .where("type", "in", opts.types)
      .orderBy("created_at", "desc");
    if (opts.sinceIso) q = q.where("created_at", ">=", opts.sinceIso);
    if (opts.routeIdFilter) q = q.where("route_id", "in", opts.routeIdFilter);
    const rows = await q.offset(0).fetch(opts.limit).execute();
    return rows as Alert[];
  } catch (e) {
    throw pgError(
      e as { code?: string; message?: string },
      "listAlertsForExport"
    );
  }
}
