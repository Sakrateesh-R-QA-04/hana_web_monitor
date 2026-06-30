import Link from "next/link";
import { formatDistanceToNow, formatDistanceToNowStrict } from "date-fns";
import {
  Activity,
  AlertTriangle,
  Bell,
  CheckCircle2,
  ChevronRight,
  Globe,
  ListOrdered,
  Search,
  Plus,
} from "lucide-react";
import { StatCard } from "@/components/StatCard";
import { ActiveIncidents, type IncidentRow } from "@/components/ActiveIncidents";
import { LoadingLink } from "@/components/LoadingLink";
import { listWebsites, getWebsiteStats, getRecentAlerts } from "@/services/websites";
import type { WebsiteUptimeStats } from "@/types/database";
import {
  getDownRoutes,
  getRecentDownAlerts,
  getRecentRecoveredAlerts,
  getRoutesByIds,
  getLatestCheckByWebsite,
} from "@/services/dashboardData";
import { formatMs, formatPercent } from "@/lib/utils";
import type { Route } from "@/types/database";

export const dynamic = "force-dynamic";

/** How many websites to show in the Overview's "Monitored websites"
 *  card. Anything past this gets a "and N more" footer linking to the
 *  full /dashboard/websites page. Tuned for screen real-estate, not
 *  query cost. */
const OVERVIEW_LIST_LIMIT = 25;

// Graceful fallback for the uptime-stats cache lookup. If the cache
// table is empty (first boot, before the daemon's first refresh) or the
// query times out, the dashboard still renders — uptime columns just
// show "—" instead of taking the whole page down with it.
async function getWebsiteStatsSafe(): Promise<WebsiteUptimeStats[]> {
  try {
    return await getWebsiteStats();
  } catch (e) {
    console.error("[dashboard] getWebsiteStats failed; rendering without stats", e);
    return [];
  }
}

export default async function OverviewPage() {
  const [websites, stats, alerts] = await Promise.all([
    listWebsites(),
    getWebsiteStatsSafe(),
    getRecentAlerts(undefined, 6),
  ]);

  const statsMap = new Map(stats.map((s) => [s.website_id, s]));
  const total = websites.length;
  const websiteIds = new Set(websites.map((w) => w.id));
  const withDown = stats.filter(
    (s) => websiteIds.has(s.website_id) && Number(s.routes_down) > 0
  ).length;
  const allUp = Math.max(0, total - withDown);
  const paused = websites.filter((w) => !w.is_active).length;
  const sortedWebsites = [...websites].sort((a, b) => {
    const da = Number(statsMap.get(a.id)?.routes_down ?? 0);
    const db = Number(statsMap.get(b.id)?.routes_down ?? 0);
    if ((db > 0 ? 1 : 0) !== (da > 0 ? 1 : 0)) return (db > 0 ? 1 : 0) - (da > 0 ? 1 : 0);
    return a.name.localeCompare(b.name);
  });
  const visibleStats = stats.filter((s) => websiteIds.has(s.website_id));
  const avgUptime =
    visibleStats.length === 0
      ? 0
      : visibleStats.reduce((a, s) => a + Number(s.uptime_24h ?? 0), 0) /
        visibleStats.length;

  // ── Targeted fetches that bypass Supabase's 1000-row default cap ───
  // The previous "fetch all routes" approach silently dropped the
  // long tail of the routes table once we crossed 1000 routes total,
  // which made the active-incidents count and last-checked map both
  // incomplete on the dashboard. We now fetch:
  //   - Only routes currently DOWN (small — only what incidents needs)
  //   - The per-site MAX(last_checked_at) via N small queries (one per
  //     site, each uses the (website_id, last_checked_at) index path)
  //   - Routes referenced by recent alerts (small — at most ~500 ids)
  //
  // Net effect: every row on the dashboard reflects accurate data
  // regardless of fleet size.
  const dayAgoIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  // Page-level data fetch — routed through services/dashboardData,
  // which dispatches to either the Supabase or MSSQL impl based on
  // USE_MSSQL. Each function is one round-trip; Promise.all parallelises.
  const [downRoutes, downAlerts, recoveredAlerts] = await Promise.all([
    getDownRoutes(),
    getRecentDownAlerts(500),
    getRecentRecoveredAlerts(dayAgoIso, 500),
  ]);

  // Resolve route → website_id for the routes referenced by recent alerts.
  // Bounded to ~500 distinct ids worst case, well under any DB row cap.
  const alertRouteIds = Array.from(
    new Set([
      ...downAlerts.map((a) => a.route_id),
      ...recoveredAlerts.map((a) => a.route_id),
    ])
  );
  const alertRoutes = await getRoutesByIds(alertRouteIds);
  // path is included so the alerts list can render `site / path`
  // — was a pre-existing bug surfaced by stricter types.
  const routeMap = new Map<
    string,
    { id: string; website_id: string; path: string }
  >(alertRoutes.map((r) => [r.id, r]));

  const siteMap = new Map(websites.map((w) => [w.id, w]));

  // Per-website MAX(last_checked_at) via a single aggregate RPC
  // (latest_check_by_website, migration 021). The previous design did
  // N parallel sub-queries — fine at N=7, but at N=500 that's 4-15
  // seconds of dashboard render time. The RPC returns one row per
  // website, computed server-side in a single GROUP BY.
  const lastCheckedByWebsite = new Map<string, string>();
  const lastCheckedRows = await getLatestCheckByWebsite();
  for (const row of lastCheckedRows) {
    if (row.last_checked_at) {
      lastCheckedByWebsite.set(row.website_id, row.last_checked_at);
    }
  }

  const incidentStart = new Map<string, string>();
  for (const a of downAlerts ?? []) {
    if (!incidentStart.has(a.route_id)) incidentStart.set(a.route_id, a.created_at);
  }

  // Last RECOVERED alert per website — used to show "Recovered N min ago"
  // on rows that are currently UP but have low 24h uptime.
  const lastRecoveredByWebsite = new Map<string, string>();
  for (const a of recoveredAlerts ?? []) {
    const r = routeMap.get(a.route_id);
    if (!r) continue;
    const prev = lastRecoveredByWebsite.get(r.website_id);
    if (!prev || a.created_at > prev) {
      lastRecoveredByWebsite.set(r.website_id, a.created_at);
    }
  }

  // downRoutes is already filtered to is_active + last_status='DOWN' on
  // the server, so no need to re-filter here. Sorted oldest-first by
  // when each incident actually started (or fall back to last_checked_at
  // if we have no DOWN alert row for it).
  const incidents: IncidentRow[] = (downRoutes ?? [])
    .sort((a: Route, b: Route) => {
      const sa = incidentStart.get(a.id) ?? a.last_checked_at ?? "";
      const sb = incidentStart.get(b.id) ?? b.last_checked_at ?? "";
      return sa.localeCompare(sb);
    })
    .map((r: Route) => ({
      route: r,
      website: siteMap.get(r.website_id),
      sinceIso: incidentStart.get(r.id) ?? r.last_checked_at ?? null,
    }));

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Overview</h1>
          <p className="text-sm text-[color:var(--muted)]">
            Last 24 hours across all monitored sites and their routes.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/dashboard/logs"
            className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-[color:var(--bg)]"
          >
            <Search size={14} /> Logs
          </Link>
          <Link
            href="/dashboard/alerts"
            className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-[color:var(--bg)]"
          >
            <Bell size={14} /> Alerts
          </Link>
          <Link
            href="/dashboard/websites"
            className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-3 py-1.5 text-sm text-white hover:bg-brand-700"
          >
            <Plus size={14} /> Add website
          </Link>
        </div>
      </div>

      {/* Hero stat row — 5 cards across to mirror UptimeRobot's fleet status. */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <StatCard
          label="Total monitors"
          value={String(total)}
          icon={Globe}
          hint={`${total === 1 ? "site" : "sites"} monitored`}
        />
        <StatCard
          label="Up"
          value={String(allUp)}
          tone="up"
          icon={CheckCircle2}
          hint={
            total > 0
              ? `${Math.round((allUp / total) * 100)}% of fleet healthy`
              : "—"
          }
        />
        <StatCard
          label="Down"
          value={String(withDown)}
          tone={withDown > 0 ? "down" : "neutral"}
          icon={AlertTriangle}
          // When exactly one site is in trouble, show its NAME directly so
          // the user can identify the offender without scanning the list.
          // Multiple offenders → fall back to the generic "needs attention".
          hint={
            withDown === 0
              ? "all clear"
              : withDown === 1
                ? `needs attention: ${
                    sortedWebsites.find(
                      (w) =>
                        Number(statsMap.get(w.id)?.routes_down ?? 0) > 0
                    )?.name ?? "1 site"
                  }`
                : `${withDown} sites need attention`
          }
          // Click-through to the websites list pre-filtered to sites with
          // active DOWN routes. Only when there's something to drill into;
          // a clickable "0" would be a dead end.
          href={
            withDown > 0 ? "/dashboard/websites?filter=down" : undefined
          }
        />
        <StatCard
          label="Paused"
          value={String(paused)}
          tone="warn"
          icon={ListOrdered}
          hint={paused > 0 ? "monitoring suspended" : "—"}
        />
        <StatCard
          label="Avg uptime (24h)"
          value={formatPercent(avgUptime)}
          tone="up"
          icon={Activity}
          hint="across all routes"
        />
      </div>

      {/* 2-column main: site list (left) + activity rail (right). */}
      <div className="grid gap-4 lg:grid-cols-[1fr_22rem]">
        {/* ── LEFT: Monitored websites as card list ───────────────── */}
        <div className="card">
          <div className="px-4 py-3 border-b flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Globe size={14} className="text-[color:var(--muted)]" />
              <span className="text-sm font-semibold">Monitored websites</span>
              <span className="text-xs text-[color:var(--muted)]">
                · {total} total
              </span>
            </div>
            <Link
              href="/dashboard/websites"
              className="text-xs text-brand-600 hover:underline inline-flex items-center gap-0.5"
            >
              All websites <ChevronRight size={12} />
            </Link>
          </div>

          {websites.length === 0 ? (
            <div className="p-10 text-center">
              <div className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-brand-500/10 text-brand-600 mb-3">
                <Globe size={20} />
              </div>
              <div className="text-sm font-medium">No websites yet</div>
              <p className="mt-1 text-xs text-[color:var(--muted)] max-w-sm mx-auto">
                Add your first website to start monitoring uptime, run SEO
                audits, and capture cross-browser screenshots.
              </p>
              <Link
                href="/dashboard/websites"
                className="mt-3 inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-3 py-1.5 text-xs text-white hover:bg-brand-700"
              >
                <Plus size={12} /> Add website
              </Link>
            </div>
          ) : (
            <ul className="divide-y">
              {/* At fleet scale (500+ sites) rendering all rows in this
                  card is unhelpful — the user wants the situational
                  overview. Show the worst N first; the existing sort
                  puts sites with DOWN routes at the top, then alpha. */}
              {sortedWebsites.slice(0, OVERVIEW_LIST_LIMIT).map((w) => {
                const s = statsMap.get(w.id);
                const down = Number(s?.routes_down ?? 0);
                const count = Number(s?.route_count ?? 0);
                const up = count - down;
                const isPaused = !w.is_active;
                const lastChecked = lastCheckedByWebsite.get(w.id);
                const uptimePct = Number(s?.uptime_24h ?? 0);
                const status: "up" | "down" | "paused" | "unknown" = isPaused
                  ? "paused"
                  : count === 0
                    ? "unknown"
                    : down > 0
                      ? "down"
                      : "up";
                // "Recently recovered": currently up but the rolling 24h
                // window still includes a recent outage. Surface a small
                // amber pill so users don't read this row as "the site has
                // been bad for 24h" when it's actually back to green.
                const recoveredAt = lastRecoveredByWebsite.get(w.id);
                const recentlyRecovered =
                  status === "up" && uptimePct < 95 && Boolean(recoveredAt);

                // "Stale": last check is older than 5× the interval. Means
                // the monitor sweep is starved (most often by a broken site
                // saturating the worker pool with 15s timeouts). The 24h
                // uptime number on this row reflects OLD checks, not real
                // current state — flag it loudly.
                const staleThresholdMs = w.interval_minutes * 60_000 * 5;
                const lastCheckMs = lastChecked
                  ? new Date(lastChecked).getTime()
                  : null;
                const isStale =
                  !isPaused &&
                  lastCheckMs !== null &&
                  Date.now() - lastCheckMs > staleThresholdMs;

                return (
                  <li
                    key={w.id}
                    className={`hover:bg-[color:var(--bg)]/50 transition-colors ${
                      down > 0 ? "bg-down/5" : ""
                    }`}
                  >
                    <LoadingLink
                      href={`/dashboard/websites/${w.id}`}
                      className="block px-4 py-3"
                      bodyClassName="w-full flex items-center gap-3"
                    >
                      {/* Status dot */}
                      <StatusDot status={status} />

                      {/* Name + URL — flex-1 so the dot/metrics get fixed
                          space and the name absorbs the rest. */}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-medium truncate">
                            {w.name}
                          </span>
                          {isPaused && (
                            <span className="rounded-full bg-warn/10 text-warn border border-warn/30 px-1.5 py-0.5 text-[10px]">
                              PAUSED
                            </span>
                          )}
                          {recentlyRecovered && (
                            <span
                              className="rounded-full bg-warn/10 text-warn border border-warn/30 px-1.5 py-0.5 text-[10px]"
                              title={`All routes currently up. Recovered ${formatDistanceToNow(new Date(recoveredAt!))} ago — the rolling 24-hour uptime still reflects the earlier outage.`}
                            >
                              RECOVERED {formatDistanceToNow(new Date(recoveredAt!))} ago
                            </span>
                          )}
                          {isStale && (
                            <span
                              className="rounded-full bg-down/10 text-down border border-down/30 px-1.5 py-0.5 text-[10px]"
                              title={`Last checked ${formatDistanceToNow(new Date(lastChecked!))} ago — should be every ${w.interval_minutes} min. The monitor is falling behind, often because another site is saturating the worker pool with timeouts. The metrics on this row may not reflect current state.`}
                            >
                              STALE
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[color:var(--muted)] truncate">
                          {w.base_url}
                        </div>
                      </div>

                      {/* Metric columns — each FIXED-WIDTH so they align
                          vertically across rows regardless of content
                          length. Right-aligned, label stacked above value. */}
                      <MetricCell
                        className="hidden sm:flex w-20"
                        label="Routes"
                        value={`${up}/${count}`}
                        valueClass={down > 0 ? "text-down" : "text-up"}
                      />
                      <MetricCell
                        className="hidden md:flex w-20"
                        label="Uptime 24h"
                        value={formatPercent(s?.uptime_24h)}
                        valueClass={
                          uptimePct >= 99
                            ? "text-up"
                            : uptimePct >= 95
                              ? ""
                              : "text-warn"
                        }
                        title="Rolling 24-hour uptime — includes any resolved downtime in the past day."
                      />
                      <MetricCell
                        className="hidden lg:flex w-20"
                        label="Response"
                        value={formatMs(s?.avg_response_ms_24h)}
                      />
                      <MetricCell
                        className="hidden xl:flex w-24"
                        label="Last check"
                        value={
                          lastChecked
                            ? formatDistanceToNowStrict(new Date(lastChecked), {
                                addSuffix: true,
                              })
                            : "—"
                        }
                        valueClass="text-xs text-[color:var(--muted)] font-normal"
                      />

                      <ChevronRight
                        size={16}
                        className="text-[color:var(--muted)] shrink-0"
                      />
                    </LoadingLink>
                  </li>
                );
              })}
            </ul>
          )}

          {/* "and N more" footer when the list is truncated — keeps the
              fleet-scale dashboard grounded with a "see everything"
              affordance. Only renders when there's actually more to see. */}
          {sortedWebsites.length > OVERVIEW_LIST_LIMIT && (
            <div className="px-4 py-3 border-t text-xs text-[color:var(--muted)] flex items-center justify-between">
              <span>
                Showing {OVERVIEW_LIST_LIMIT} of {sortedWebsites.length} sites
                (worst-first)
              </span>
              <Link
                href="/dashboard/websites"
                className="text-brand-600 hover:underline inline-flex items-center gap-0.5"
              >
                View all sites <ChevronRight size={12} />
              </Link>
            </div>
          )}
        </div>

        {/* ── RIGHT RAIL: compact recent alerts list ──────────────── */}
        <div className="card self-start">
          <div className="px-4 py-3 border-b flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bell size={14} className="text-[color:var(--muted)]" />
              <span className="text-sm font-semibold">Recent alerts</span>
            </div>
            {alerts.length > 0 && (
              <Link
                href="/dashboard/alerts"
                className="text-xs text-brand-600 hover:underline inline-flex items-center gap-0.5"
              >
                View all <ChevronRight size={12} />
              </Link>
            )}
          </div>
          {alerts.length === 0 ? (
            <div className="p-6 text-center">
              <div className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-up/10 text-up mb-2">
                <CheckCircle2 size={18} />
              </div>
              <div className="text-sm font-medium">All quiet</div>
              <p className="text-xs text-[color:var(--muted)] mt-0.5">
                No alerts yet.
              </p>
            </div>
          ) : (
            <ul className="divide-y max-h-[28rem] overflow-y-auto">
              {alerts.map((a) => {
                const r = routeMap.get(a.route_id);
                const site = r ? siteMap.get(r.website_id) : undefined;
                const isDown = a.type === "DOWN";
                return (
                  <li
                    key={a.id}
                    className="px-3 py-2 flex items-center gap-2 text-xs hover:bg-[color:var(--bg)]/50 transition-colors"
                    title={a.message ?? undefined}
                  >
                    <span
                      className={`h-2 w-2 rounded-full shrink-0 ${
                        isDown ? "bg-down" : "bg-up"
                      }`}
                      aria-hidden
                    />
                    <span
                      className={`shrink-0 font-semibold uppercase tracking-wide text-[10px] ${
                        isDown ? "text-down" : "text-up"
                      }`}
                    >
                      {a.type}
                    </span>
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-medium">
                        {site?.name ?? "Unknown"}
                      </span>
                      {r?.path && (
                        <span className="font-mono text-[10px] text-[color:var(--muted)] ml-1">
                          {r.path}
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 text-[color:var(--muted)] whitespace-nowrap">
                      {formatDistanceToNow(new Date(a.created_at), {
                        addSuffix: false,
                      })}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      {/* Active incidents — kept below the websites list so the dashboard
          opens with the fleet roll-up first. The incidents panel
          self-collapses when there's nothing to show. */}
      <ActiveIncidents incidents={incidents} />
    </div>
  );
}

/**
 * Right-aligned metric cell for the website list rows. Fixed width via
 * the `className` prop ensures every row's columns line up vertically
 * regardless of the value's character length. Labels live above values
 * in matching uppercase tracking-wide style across the dashboard.
 */
function MetricCell({
  className,
  label,
  value,
  valueClass = "",
  title,
}: {
  className: string;
  label: string;
  value: string;
  valueClass?: string;
  title?: string;
}) {
  return (
    <div
      className={`flex-col items-end shrink-0 ${className}`}
      title={title}
    >
      <span className="text-[11px] text-[color:var(--muted)] uppercase tracking-wide truncate w-full text-right">
        {label}
      </span>
      <span
        className={`text-sm font-medium truncate w-full text-right ${valueClass}`}
      >
        {value}
      </span>
    </div>
  );
}

function StatusDot({
  status,
}: {
  status: "up" | "down" | "paused" | "unknown";
}) {
  const cls =
    status === "up"
      ? "bg-up"
      : status === "down"
        ? "bg-down"
        : status === "paused"
          ? "bg-warn"
          : "bg-[color:var(--border)]";
  const ring =
    status === "up"
      ? "ring-up/20"
      : status === "down"
        ? "ring-down/20"
        : status === "paused"
          ? "ring-warn/20"
          : "ring-[color:var(--border)]/20";
  const pulse = status === "down" ? "animate-pulse" : "";
  return (
    <span
      className={`inline-block h-2.5 w-2.5 rounded-full ring-4 shrink-0 ${cls} ${ring} ${pulse}`}
      aria-label={`status: ${status}`}
    />
  );
}

