import { ListOrdered } from "lucide-react";
import { LogsTable, type LogRow } from "@/components/LogsTable";
import { LogsFilters } from "@/components/LogsFilters";
import { Pagination } from "@/components/Pagination";
import { pgError } from "@/lib/utils";
import {
  listWebsiteNames,
  searchRoutesForKeyword,
  listLogsPage,
} from "@/services/dashboardData";
import { getRoutesByIds } from "@/services/dashboardData";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

type Search = { page?: string; status?: string; q?: string };

export default async function LogsPage(
  props: {
    searchParams: Promise<Search>;
  }
) {
  const searchParams = await props.searchParams;
  const page = Math.max(1, Number(searchParams?.page ?? 1) || 1);
  const status = searchParams?.status;
  const qRaw = (searchParams?.q ?? "").trim();

  // Routed through services/dashboardData (USE_MSSQL aware).
  const websites = await listWebsiteNames();
  const siteMap = new Map(websites.map((w) => [w.id, w]));

  // Build the route_id allowlist when a keyword is active. The
  // searchRoutesForKeyword helper handles pagination on both backends.
  const ID_CAP = 300;
  let routeIdAllow: string[] | null = null;
  let allowTruncated = false;
  if (qRaw) {
    const q = qRaw.toLowerCase();
    const matchedSiteIds = new Set(
      websites.filter((w) => w.name.toLowerCase().includes(q)).map((w) => w.id)
    );
    const search = await searchRoutesForKeyword(qRaw, matchedSiteIds, ID_CAP);
    routeIdAllow = search.ids;
    allowTruncated = search.truncated;
  }

  if (routeIdAllow !== null && routeIdAllow.length === 0) {
    // No routes matched the keyword — short-circuit with empty result.
    return (
      <LogsView
        page={page}
        total={0}
        rows={[]}
        searchParams={searchParams}
        allowTruncated={false}
      />
    );
  }

  // Backend-aware paginated logs query — bounded to last 30 days,
  // estimated count for fast pagination on big tables.
  const { rows: data, total: count } = await listLogsPage({
    status,
    routeIds: routeIdAllow ?? undefined,
    lookbackDays: 30,
    page,
    pageSize: PAGE_SIZE,
  });

  // Look up route paths ONLY for the route_ids appearing in the visible
  // logs (at most PAGE_SIZE distinct ids — bounded). Site names come
  // straight from monitoring_logs.website_id (denormalized via migration 019).
  const visibleRouteIds = Array.from(
    new Set(data.map((l) => l.route_id))
  );
  const routesForLogs =
    visibleRouteIds.length > 0
      ? await getRoutesByIds(visibleRouteIds)
      : [];
  const routeMap = new Map<string, { id: string; path: string }>(
    routesForLogs.map((r) => [r.id, { id: r.id, path: r.path }])
  );

  const rows: LogRow[] = data.map((l) => {
    const r = routeMap.get(l.route_id);
    // l.website_id is the denormalized column; falls back to undefined
    // for ancient rows from before migration 019 (none should exist now,
    // but the guard is cheap).
    const site = l.website_id ? siteMap.get(l.website_id) : undefined;
    return {
      ...l,
      website_name: site?.name,
      route_path: r?.path,
    };
  });

  return (
    <LogsView
      page={page}
      total={count ?? 0}
      rows={rows}
      searchParams={searchParams}
      allowTruncated={allowTruncated}
    />
  );
}

function LogsView({
  page,
  total,
  rows,
  searchParams,
  allowTruncated,
}: {
  page: number;
  total: number;
  rows: LogRow[];
  searchParams: Search;
  allowTruncated: boolean;
}) {
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold inline-flex items-center gap-2">
          <ListOrdered size={20} className="text-[color:var(--muted)]" />
          Logs
        </h1>
        <p className="text-sm text-[color:var(--muted)]">
          All route checks — newest first. {PAGE_SIZE} per page.
        </p>
      </div>

      <LogsFilters total={total} />
      {allowTruncated && (
        <div className="card border-l-4 border-l-warn p-3 text-sm text-[color:var(--muted)]">
          Keyword matched more than 300 routes — showing logs for the first 300
          only. Narrow the search for a complete view.
        </div>
      )}
      <LogsTable logs={rows} />

      <div className="card">
        <Pagination
          page={page}
          pageSize={PAGE_SIZE}
          total={total}
          basePath="/dashboard/logs"
          params={{
            status: searchParams?.status,
            q: searchParams?.q,
          }}
        />
      </div>
    </div>
  );
}
