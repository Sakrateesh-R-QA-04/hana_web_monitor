import { Bell } from "lucide-react";
import { Pagination } from "@/components/Pagination";
import {
  AlertsTable,
  type AlertContext,
  type AlertRowData,
} from "@/components/AlertsTable";
import { ExportAlertsModal } from "@/components/ExportAlertsModal";
import {
  listWebsiteNamesAndUrls,
  listAlertsPage,
  getRoutesByIds,
  getMonitoringLogsForRoutesInWindow,
} from "@/services/dashboardData";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

/**
 * Stitch the URL that was actually pinged — the same formula used by
 * services/monitor.ts so the display matches what the checker tried.
 */
function buildTargetUrl(base: string, path: string): string {
  try {
    return new URL(path, base).toString();
  } catch {
    return base.replace(/\/+$/, "") + (path.startsWith("/") ? path : `/${path}`);
  }
}

export default async function AlertsPage(
  props: {
    searchParams: Promise<{ page?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const page = Math.max(1, Number(searchParams?.page ?? 1) || 1);

  // Fetch websites + the paginated alerts page in parallel. All
  // queries on this page now flow through services/dashboardData,
  // so the page is fully backend-aware (Supabase or MSSQL).
  const [websites, alertsRes] = await Promise.all([
    listWebsiteNamesAndUrls(),
    listAlertsPage(page, PAGE_SIZE),
  ]);

  const siteMap = new Map(websites.map((w) => [w.id, w]));

  // Look up route paths only for the alerts on this page.
  const visibleRouteIds = Array.from(
    new Set(alertsRes.rows.map((a) => a.route_id))
  );
  const routesForAlerts =
    visibleRouteIds.length > 0 ? await getRoutesByIds(visibleRouteIds) : [];
  const routeMap = new Map<
    string,
    { id: string; path: string; website_id: string }
  >(routesForAlerts.map((r) => [r.id, r]));
  const total = alertsRes.total;
  const alerts = alertsRes.rows as AlertRowData[];

  // --- Look up the monitoring_log that captures what each DOWN alert saw.
  // Bounded query over the time window of the current page so we don't scan
  // the whole table. We also fetch RECOVERED-adjacent logs so the user can
  // see the UP response that ended the incident.
  const contextById: Record<number, AlertContext> = {};

  if (alerts.length > 0) {
    // Range: 5 minutes before the oldest alert → 1 minute after the newest.
    const sortedTimes = alerts
      .map((a) => new Date(a.created_at).getTime())
      .sort((a, b) => a - b);
    const windowStart = new Date(sortedTimes[0] - 5 * 60_000).toISOString();
    const windowEnd = new Date(
      sortedTimes[sortedTimes.length - 1] + 60_000
    ).toISOString();

    const routeIds = Array.from(new Set(alerts.map((a) => a.route_id)));
    const logs = await getMonitoringLogsForRoutesInWindow(
      routeIds,
      windowStart,
      windowEnd
    );

    // Build an in-memory index: route_id → logs sorted by checked_at.
    const logsByRoute = new Map<
      string,
      Array<{
        status: string;
        status_code: number | null;
        response_ms: number | null;
        error_message: string | null;
        checked_at: string;
      }>
    >();
    for (const l of logs) {
      const arr = logsByRoute.get(l.route_id) ?? [];
      arr.push(l);
      logsByRoute.set(l.route_id, arr);
    }

    for (const a of alerts) {
      const r = routeMap.get(a.route_id);
      const site = r ? siteMap.get(r.website_id) : undefined;
      const targetUrl =
        site && r ? buildTargetUrl(site.base_url, r.path) : null;

      // Find the log closest to alert.created_at whose direction matches.
      //  - DOWN alert → look for a DOWN log at or just before the alert time
      //  - RECOVERED alert → look for the first UP log at or just before
      const alertTime = new Date(a.created_at).getTime();
      const candidateLogs = logsByRoute.get(a.route_id) ?? [];
      const wantedStatus = a.type === "DOWN" ? "DOWN" : "UP";
      // Allow a small forward tolerance (2s) for clock skew between the
      // monitor writing the log and writing the alert row.
      const match = [...candidateLogs]
        .reverse()
        .find(
          (l) =>
            l.status === wantedStatus &&
            new Date(l.checked_at).getTime() <= alertTime + 2_000
        );

      contextById[a.id] = {
        siteId: site?.id ?? null,
        siteName: site?.name ?? null,
        routePath: r?.path ?? null,
        targetUrl,
        observation: match
          ? {
              status_code: match.status_code,
              response_ms: match.response_ms,
              error_message: match.error_message,
              checked_at: match.checked_at,
            }
          : null,
      };
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold inline-flex items-center gap-2">
            <Bell size={20} className="text-[color:var(--muted)]" />
            Alerts
          </h1>
          <p className="text-sm text-[color:var(--muted)]">
            Incidents triggered when a route transitions between UP and DOWN.
            Click a DOWN row to see the exact HTTP status, response time, and
            error reported by the checker. {PAGE_SIZE} per page.
          </p>
        </div>
        <ExportAlertsModal />
      </div>

      <div className="card overflow-x-auto">
        {alerts.length === 0 ? (
          <div className="px-3 py-10 text-center text-[color:var(--muted)] text-sm">
            No alerts yet — all quiet.
          </div>
        ) : (
          <AlertsTable alerts={alerts} contextById={contextById} />
        )}
        <Pagination
          page={page}
          pageSize={PAGE_SIZE}
          total={total}
          basePath="/dashboard/alerts"
        />
      </div>
    </div>
  );
}
