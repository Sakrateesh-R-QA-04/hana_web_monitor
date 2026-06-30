import { notFound } from "next/navigation";
import { format, formatDistanceToNow } from "date-fns";
import Link from "next/link";
import { Search, Monitor, ChevronLeft, Activity } from "lucide-react";
import { StatusBadge } from "@/components/StatusBadge";
import { SyncSitemapButton } from "@/components/SyncSitemapButton";
import { SitemapSyncStatus } from "@/components/SitemapSyncStatus";
import { SiteRedirects } from "@/components/SiteRedirects";
import { RedirectRulesCard } from "@/components/RedirectRulesCard";
import { RecheckButton } from "@/components/RecheckButton";
import { AddRouteForm } from "@/components/AddRouteForm";
import { RouteActions } from "@/components/RouteActions";
import { WebsiteActions } from "@/components/WebsiteActions";
import { LogsTable, type LogRow } from "@/components/LogsTable";
import { UptimeBars } from "@/components/UptimeBars";
import { ResponseTimeChart } from "@/components/ResponseTimeChart";
import { SslDomainCard } from "@/components/SslDomainCard";
import {
  getWebsite,
  getLogsForWebsite,
  getRecentAlerts,
} from "@/services/websites";
import { listRoutes, getRouteStats } from "@/services/routes";
import { getHourlyUptimeForWebsite } from "@/services/dashboardData";
import { getSslInfo } from "@/services/sslCheck";
import { listSiteRedirects } from "@/services/siteRedirect";
import {
  listRulesForWebsite,
  getRulesCsvStatus,
} from "@/services/redirectRulesCsv";
import {
  bucketsFromAggregates,
  findCurrentRunStartedAt,
  formatRunDuration,
} from "@/lib/uptime";
import { formatMs, formatPercent } from "@/lib/utils";

export const dynamic = "force-dynamic";

export default async function WebsiteDetailPage(props: {
  params: Promise<{ id: string }>;
}) {
  const params = await props.params;
  const website = await getWebsite(params.id);
  if (!website) notFound();

  // Server-side aggregate for the "Last 24 hours" hourly bar chart.
  // Returns at most 24 rows (one per hour with data) — much cheaper than
  // pulling every raw log into the page when the site has many routes.
  const [
    routes,
    routeStats,
    logs,
    alerts,
    ssl,
    hourlyAggregates,
    siteRedirects,
    redirectRules,
    rulesCsvStatus,
  ] = await Promise.all([
    listRoutes(website.id),
    getRouteStats(website.id),
    // 24h window, capped at 300 — enough for the response-time chart
    // and the recent-checks table. Larger windows hit the statement
    // timeout on multi-hundred-route sites (see migration 018).
    getLogsForWebsite(website.id, 300, 24),
    getRecentAlerts(website.id, 20),
    getSslInfo(website.base_url),
    // Routed through services/dashboardData → swaps Supabase ↔ MSSQL
    // based on USE_MSSQL.
    getHourlyUptimeForWebsite(website.id),
    // Cross-domain redirect history (migration 011). Returns [] for
    // sites that have never been observed redirecting — the card
    // hides itself in that case.
    listSiteRedirects(website.id),
    // rules.csv content + fetch status (migration 015). The card
    // always renders even when empty so the user can click "Sync
    // rules.csv" to discover whether one exists.
    listRulesForWebsite(website.id),
    getRulesCsvStatus(website.id),
  ]);

  const statsMap = new Map(routeStats.map((s) => [s.route_id, s]));
  const routeMap = new Map(routes.map((r) => [r.id, r]));

  // Site is "DOWN" iff any active route is DOWN.
  const STATUS_ORDER: Record<string, number> = { DOWN: 0, "": 1, UP: 2 };
  const sortedRoutes = [...routes].sort((a, b) => {
    const oa = STATUS_ORDER[a.last_status ?? ""] ?? 1;
    const ob = STATUS_ORDER[b.last_status ?? ""] ?? 1;
    if (oa !== ob) return oa - ob;
    return a.path.localeCompare(b.path);
  });
  const totalRoutes = routes.length;
  const routesDown = routes.filter(
    (r) => r.last_status === "DOWN" && r.is_active
  ).length;
  const siteStatus: "UP" | "DOWN" | null =
    routes.length === 0
      ? null
      : routesDown > 0
        ? "DOWN"
        : routes.some((r) => r.last_status === "UP")
          ? "UP"
          : null;

  // Currently-up duration: roll across all logs to find the most recent
  // status transition. We treat the site's status as the inverse of "any
  // route DOWN", so a change matters if it flipped that aggregate.
  const ascLogs = [...logs].sort((a, b) =>
    a.checked_at.localeCompare(b.checked_at)
  );
  const runStartedAt = findCurrentRunStartedAt(ascLogs, siteStatus);
  const runDuration = runStartedAt
    ? formatRunDuration(runStartedAt, Date.now())
    : "—";

  // 24-hour aggregate uptime + hourly bars.
  // Bars built from server-side aggregates so we see all 24 hours of
  // history, not just the last few minutes worth of fetched logs.
  const day = 24 * 60 * 60_000;
  void day; // kept for future windowed calcs
  const hourBuckets = bucketsFromAggregates(hourlyAggregates);
  // True 24h uptime: sum across the hourly aggregate (covers full 24h
  // even when raw logs only span a few minutes).
  const aggUp = hourlyAggregates.reduce(
    (a, h) => a + Number(h.up_count ?? 0),
    0
  );
  const aggDown = hourlyAggregates.reduce(
    (a, h) => a + Number(h.down_count ?? 0),
    0
  );
  const aggTotal = aggUp + aggDown;
  const last24h = {
    uptime: aggTotal === 0 ? 0 : (aggUp / aggTotal) * 100,
    total: aggTotal,
    ups: aggUp,
    downs: aggDown,
  };

  // Last check timestamp across all routes.
  const lastCheckedAt = routes
    .map((r) => r.last_checked_at)
    .filter(Boolean)
    .sort()
    .reverse()[0] as string | undefined;

  const avgResponse =
    routeStats.length === 0
      ? 0
      : Math.round(
          routeStats.reduce(
            (a, s) => a + Number(s.avg_response_ms_24h ?? 0),
            0
          ) / routeStats.length
        );

  const logRows: LogRow[] = logs.map((l) => ({
    ...l,
    website_name: website.name,
    route_path: routeMap.get(l.route_id)?.path,
  }));

  // Incidents last 24h: count DOWN→UP transitions on the site as a whole.
  // Approximation: number of DOWN alerts created in the last 24h.
  const dayAgoMs = Date.now() - day;
  const incidents24h = alerts.filter(
    (a) => a.type === "DOWN" && new Date(a.created_at).getTime() >= dayAgoMs
  ).length;

  return (
    <div className="space-y-4">
      {/* ── Breadcrumb + Title row ──────────────────────────────────── */}
      <div>
        <Link
          href="/dashboard/websites"
          className="inline-flex items-center gap-1 text-xs text-[color:var(--muted)] hover:underline"
        >
          <ChevronLeft size={12} /> Websites
        </Link>
      </div>

      {/* ── Hero: status badge + name + base URL + actions ──────────── */}
      <div className="card p-4 flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div
            className={`shrink-0 grid place-items-center h-14 w-14 rounded-full border-4 ${
              siteStatus === "UP"
                ? "border-up/30 bg-up/10 text-up"
                : siteStatus === "DOWN"
                  ? "border-down/30 bg-down/10 text-down"
                  : "border-[color:var(--border)] bg-[color:var(--bg)] text-[color:var(--muted)]"
            }`}
            aria-label={`Site is ${siteStatus ?? "unknown"}`}
          >
            <Activity size={22} />
          </div>
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold truncate">{website.name}</h1>
            <a
              href={website.base_url}
              target="_blank"
              rel="noreferrer"
              className="text-sm text-[color:var(--muted)] hover:underline break-all"
            >
              HTTP/S monitor for {website.base_url}
            </a>
            <div className="mt-1 flex flex-wrap gap-1.5">
              <span className="rounded-full border bg-[color:var(--bg)] px-2 py-0.5 text-[11px] text-[color:var(--muted)]">
                {website.interval_minutes}-min interval
              </span>
              <span className="rounded-full border bg-[color:var(--bg)] px-2 py-0.5 text-[11px] text-[color:var(--muted)]">
                {totalRoutes} route{totalRoutes === 1 ? "" : "s"}
              </span>
              {website.staging_url && (
                <span className="rounded-full border border-warn/30 bg-warn/10 px-2 py-0.5 text-[11px] text-warn">
                  Staging configured
                </span>
              )}
              {!website.is_active && (
                <span className="rounded-full border border-warn/30 bg-warn/10 px-2 py-0.5 text-[11px] text-warn">
                  PAUSED
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/dashboard/websites/${website.id}/seo`}
            className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-[color:var(--bg)]"
          >
            <Search size={14} /> SEO report
          </Link>
          <Link
            href={`/dashboard/websites/${website.id}/compat`}
            className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-[color:var(--bg)]"
          >
            <Monitor size={14} /> Compatibility
          </Link>
          <RecheckButton websiteId={website.id} />
          <SyncSitemapButton websiteId={website.id} />
          <WebsiteActions website={website} />
        </div>
      </div>

      {/* ── 3-stat row + right rail (UptimeRobot layout) ─────────────── */}
      <div className="grid gap-3 lg:grid-cols-[1fr_18rem]">
        <div className="grid gap-3 sm:grid-cols-3">
          {/* Current status */}
          <div className="card p-4">
            <div className="text-xs text-[color:var(--muted)]">
              Current status
            </div>
            <div
              className={`mt-1 text-2xl font-semibold ${
                siteStatus === "UP"
                  ? "text-up"
                  : siteStatus === "DOWN"
                    ? "text-down"
                    : ""
              }`}
            >
              {siteStatus ?? "Unknown"}
            </div>
            <div className="mt-1 text-xs text-[color:var(--muted)]">
              {siteStatus === "UP"
                ? `Currently up for ${runDuration}`
                : siteStatus === "DOWN"
                  ? `${routesDown} of ${totalRoutes} routes down`
                  : "No checks yet"}
            </div>
          </div>

          {/* Last check */}
          <div className="card p-4">
            <div className="text-xs text-[color:var(--muted)]">Last check</div>
            <div className="mt-1 text-2xl font-semibold">
              {lastCheckedAt
                ? formatDistanceToNow(new Date(lastCheckedAt), {
                    addSuffix: false,
                  })
                : "—"}
            </div>
            <div className="mt-1 text-xs text-[color:var(--muted)]">
              {lastCheckedAt
                ? `Checked every ${website.interval_minutes}m`
                : "No checks yet"}
            </div>
          </div>

          {/* Last 24 hours with hourly bars */}
          <div className="card p-4">
            <div className="flex items-center justify-between">
              <div className="text-xs text-[color:var(--muted)]">
                Last 24 hours
              </div>
              <div className="text-xs font-semibold text-up">
                {formatPercent(last24h.uptime)}
              </div>
            </div>
            <div className="mt-2">
              <UptimeBars buckets={hourBuckets} height={24} />
            </div>
            <div className="mt-2 text-xs text-[color:var(--muted)]">
              {incidents24h} incident{incidents24h === 1 ? "" : "s"} ·{" "}
              {last24h.downs} down check{last24h.downs === 1 ? "" : "s"}
            </div>
          </div>
        </div>

        {/* Right rail */}
        <div className="grid gap-3">
          <SslDomainCard ssl={ssl} />
          <div className="card p-3">
            <div className="text-sm font-medium mb-1">Avg response (24h)</div>
            <div className="text-2xl font-semibold">{formatMs(avgResponse)}</div>
            <div className="text-xs text-[color:var(--muted)] mt-1">
              Across {routeStats.length} active route
              {routeStats.length === 1 ? "" : "s"}
            </div>
          </div>
        </div>
      </div>

      {/* ── Uptime stats over time ──────────────────────────────────── */}
      {/* 7d/30d tiles were removed — they relied on the in-memory logs
          window which now only covers 24h. The 24h figure here matches
          the server-side aggregate above so the page is consistent. */}
      <div className="card p-4">
        <div className="text-sm font-medium mb-3">Uptime stats</div>
        <div className="grid gap-4 sm:grid-cols-1">
          <UptimeStatBlock label="Last 24 hours" stats={last24h} />
        </div>
      </div>

      {/* ── Response time chart ─────────────────────────────────────── */}
      <div className="card p-4">
        <div className="flex items-center justify-between mb-2">
          <div className="text-sm font-medium">Response time</div>
          <div className="text-xs text-[color:var(--muted)]">
            Last {logs.length} checks
          </div>
        </div>
        <ResponseTimeChart logs={logs} height={220} />
      </div>

      {/* ── Routes table ────────────────────────────────────────────── */}
      <div>
        <div className="flex items-center justify-between mb-2">
          <div className="text-sm font-medium">Routes</div>
          <AddRouteForm websiteId={website.id} />
        </div>
        <div className="mb-2 space-y-2">
          <SiteRedirects
            websiteId={website.id}
            redirects={siteRedirects}
            intervalMinutes={website.interval_minutes}
          />
          <RedirectRulesCard
            websiteId={website.id}
            rules={redirectRules}
            status={rulesCsvStatus}
          />
          <SitemapSyncStatus website={website} />
        </div>
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-xs text-[color:var(--muted)]">
              <tr className="text-left">
                <th className="px-3 py-2 font-medium">Path</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Uptime 24h</th>
                <th className="px-3 py-2 font-medium">Avg response</th>
                <th className="px-3 py-2 font-medium">Last checked</th>
                <th className="px-3 py-2 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {sortedRoutes.map((r) => {
                const s = statsMap.get(r.id);
                const isDown = r.last_status === "DOWN";
                return (
                  <tr
                    key={r.id}
                    className={`border-t ${isDown ? "bg-down/5" : ""}`}
                  >
                    <td className="px-3 py-2 font-mono text-xs">
                      {r.path}
                      {!r.is_active && (
                        <span className="ml-2 rounded-full bg-warn/10 text-warn border border-warn/30 px-1.5 py-0.5 text-[10px]">
                          PAUSED
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <StatusBadge status={r.last_status} size="sm" />
                    </td>
                    <td className="px-3 py-2">
                      {formatPercent(s?.uptime_24h)}
                    </td>
                    <td className="px-3 py-2">
                      {formatMs(s?.avg_response_ms_24h)}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      {r.last_checked_at
                        ? format(
                            new Date(r.last_checked_at),
                            "MMM d, HH:mm:ss"
                          )
                        : "—"}
                    </td>
                    <td className="px-3 py-2">
                      <RouteActions id={r.id} isActive={r.is_active} />
                    </td>
                  </tr>
                );
              })}
              {routes.length === 0 && (
                <tr>
                  <td
                    colSpan={6}
                    className="px-3 py-10 text-center text-[color:var(--muted)]"
                  >
                    No routes yet. Click "Sync sitemap" above to pull them
                    from{" "}
                    <code className="font-mono text-xs">/sitemap.xml</code>,
                    or add one manually.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ── Recent alerts ───────────────────────────────────────────── */}
      <div>
        <div className="text-sm font-medium mb-2">Recent alerts</div>
        <div className="card">
          <ul className="divide-y">
            {alerts.map((a) => {
              const r = routeMap.get(a.route_id);
              return (
                <li
                  key={a.id}
                  className="px-3 py-2 text-sm flex items-center gap-3"
                >
                  <span
                    className={
                      a.type === "DOWN"
                        ? "text-down font-medium"
                        : "text-up font-medium"
                    }
                  >
                    {a.type}
                  </span>
                  <span className="font-mono text-xs">{r?.path ?? "—"}</span>
                  <span className="text-[color:var(--muted)] truncate">
                    {a.message}
                  </span>
                  <span className="ml-auto text-xs text-[color:var(--muted)] whitespace-nowrap">
                    {format(new Date(a.created_at), "MMM d, HH:mm")}
                    {a.email_sent ? " · ✉ sent" : ""}
                  </span>
                </li>
              );
            })}
            {alerts.length === 0 && (
              <li className="px-3 py-6 text-center text-sm text-[color:var(--muted)]">
                No alerts for this site yet.
              </li>
            )}
          </ul>
        </div>
      </div>

      {/* ── Recent checks (existing logs table) ─────────────────────── */}
      <div>
        <div className="text-sm font-medium mb-2">Recent checks</div>
        <LogsTable logs={logRows} />
      </div>
    </div>
  );
}

function UptimeStatBlock({
  label,
  stats,
}: {
  label: string;
  stats: { uptime: number; total: number; ups: number; downs: number };
}) {
  return (
    <div>
      <div className="text-xs text-[color:var(--muted)]">{label}</div>
      <div
        className={`mt-1 text-2xl font-semibold ${
          stats.total === 0
            ? "text-[color:var(--muted)]"
            : stats.uptime === 100
              ? "text-up"
              : stats.uptime >= 99
                ? "text-up"
                : stats.uptime >= 95
                  ? "text-warn"
                  : "text-down"
        }`}
      >
        {stats.total === 0 ? "—" : formatPercent(stats.uptime)}
      </div>
      <div className="mt-1 text-xs text-[color:var(--muted)]">
        {stats.total === 0
          ? "No data"
          : `${stats.ups + stats.downs} checks · ${stats.downs} down`}
      </div>
    </div>
  );
}
