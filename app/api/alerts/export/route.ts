import { NextResponse } from "next/server";
import {
  listWebsiteNamesAndUrls,
  listRouteIdsForWebsite,
  listAlertsForExport,
  getRoutesByIds,
  getMonitoringLogsForRoutesInWindow,
} from "@/services/dashboardData";
import { renderAlertsPdf, type AlertExportRow } from "@/services/alertsPdf";
import type { AlertType } from "@/types/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const VALID_TYPES: AlertType[] = ["DOWN", "RECOVERED"];
const VALID_RANGES = ["24h", "7d", "30d", "all"] as const;
type Range = (typeof VALID_RANGES)[number];

function rangeToSince(range: Range): Date | null {
  const now = Date.now();
  if (range === "24h") return new Date(now - 24 * 60 * 60 * 1000);
  if (range === "7d") return new Date(now - 7 * 24 * 60 * 60 * 1000);
  if (range === "30d") return new Date(now - 30 * 24 * 60 * 60 * 1000);
  return null;
}

function rangeLabel(range: Range): string {
  if (range === "24h") return "Last 24 hours";
  if (range === "7d") return "Last 7 days";
  if (range === "30d") return "Last 30 days";
  return "All time";
}

function buildTargetUrl(base: string, path: string): string {
  try {
    return new URL(path, base).toString();
  } catch {
    return base.replace(/\/+$/, "") + (path.startsWith("/") ? path : `/${path}`);
  }
}

function csvEscape(v: string | number | null | undefined): string {
  if (v == null) return "";
  const s = String(v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function rowsToCsv(rows: AlertExportRow[]): string {
  const header = [
    "alert_id",
    "created_at",
    "type",
    "website",
    "route_path",
    "target_url",
    "http_status",
    "response_ms",
    "error_message",
    "message",
    "email_sent",
    "observed_at",
  ];
  const lines = [header.map(csvEscape).join(",")];
  for (const r of rows) {
    lines.push(
      [
        r.alert.id,
        r.alert.created_at,
        r.alert.type,
        r.site?.name ?? "",
        r.route?.path ?? "",
        r.targetUrl ?? "",
        r.statusCode ?? "",
        r.responseMs ?? "",
        r.errorMessage ?? "",
        r.alert.message ?? "",
        r.alert.email_sent ? "yes" : "no",
        r.checkedAt ?? "",
      ]
        .map(csvEscape)
        .join(",")
    );
  }
  return lines.join("\r\n");
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);

    // Parse & validate filters
    const typesRaw = url.searchParams.get("types");
    const types: AlertType[] =
      typesRaw
        ?.split(",")
        .map((s) => s.trim().toUpperCase())
        .filter((s): s is AlertType => VALID_TYPES.includes(s as AlertType)) ?? [
        "DOWN",
        "RECOVERED",
      ];

    const rangeRaw = url.searchParams.get("range") ?? "7d";
    const range: Range = VALID_RANGES.includes(rangeRaw as Range)
      ? (rangeRaw as Range)
      : "7d";
    const since = rangeToSince(range);

    const websiteId = url.searchParams.get("website_id");
    const format = (url.searchParams.get("format") ?? "pdf").toLowerCase();
    const limit = Math.min(
      2000,
      Math.max(1, Number(url.searchParams.get("limit") ?? 1000) || 1000)
    );

    // Fetch websites for lookup. All data access goes through the
    // backend-aware services/dashboardData layer, so this route works
    // identically against Supabase or MSSQL.
    const websites = await listWebsiteNamesAndUrls();
    const siteMap = new Map(websites.map((w) => [w.id, w]));

    let routeIdFilter: string[] | null = null;
    if (websiteId) {
      // Per-site fetch — bounded to that site's route count.
      routeIdFilter = await listRouteIdsForWebsite(websiteId);
      if (routeIdFilter.length === 0) {
        // No routes for this site → no alerts possible
        return emptyResponse(
          format,
          `alerts-${websiteId}-empty`,
          types,
          range
        );
      }
    }

    // Fetch alerts (filtered by type, time window, and optional route set).
    const alertList = await listAlertsForExport({
      types,
      sinceIso: since ? since.toISOString() : null,
      routeIdFilter,
      limit,
    });

    // Build the route lookup map from only the route_ids that actually
    // appear in this export (bounded to ≤ `limit` distinct ids, default
    // 1000, max 2000). This bypasses the 1000-row truncation that the
    // old "fetch all routes" approach hit on multi-thousand-route fleets.
    const routeMap = new Map<
      string,
      { id: string; path: string; website_id: string }
    >();
    if (alertList.length > 0) {
      const alertRouteIds = Array.from(
        new Set(alertList.map((a) => a.route_id))
      );
      const routesForAlerts = await getRoutesByIds(alertRouteIds);
      for (const r of routesForAlerts) routeMap.set(r.id, r);
    }

    // Fetch matching monitoring_logs in bulk (bounded time window).
    const rows: AlertExportRow[] = [];
    if (alertList.length > 0) {
      const sortedTimes = alertList
        .map((a) => new Date(a.created_at).getTime())
        .sort((a, b) => a - b);
      const windowStart = new Date(
        sortedTimes[0] - 5 * 60_000
      ).toISOString();
      const windowEnd = new Date(
        sortedTimes[sortedTimes.length - 1] + 60_000
      ).toISOString();
      const routeIds = Array.from(new Set(alertList.map((a) => a.route_id)));

      const logs = await getMonitoringLogsForRoutesInWindow(
        routeIds,
        windowStart,
        windowEnd
      );

      const logsByRoute = new Map<string, typeof logs>();
      for (const l of logs) {
        const arr = logsByRoute.get(l.route_id) ?? [];
        arr.push(l);
        logsByRoute.set(l.route_id, arr);
      }

      for (const a of alertList) {
        const r = routeMap.get(a.route_id) ?? null;
        const site = r ? siteMap.get(r.website_id) ?? null : null;
        const targetUrl =
          site && r ? buildTargetUrl(site.base_url, r.path) : null;

        const alertTime = new Date(a.created_at).getTime();
        const wantedStatus = a.type === "DOWN" ? "DOWN" : "UP";
        const candidateLogs = logsByRoute.get(a.route_id) ?? [];
        const match = [...candidateLogs]
          .reverse()
          .find(
            (l) =>
              l.status === wantedStatus &&
              new Date(l.checked_at).getTime() <= alertTime + 2_000
          );

        rows.push({
          alert: a,
          site,
          route: r,
          targetUrl,
          statusCode: match?.status_code ?? null,
          responseMs: match?.response_ms ?? null,
          errorMessage: match?.error_message ?? null,
          checkedAt: match?.checked_at ?? null,
        });
      }
    }

    const siteFilterName = websiteId
      ? siteMap.get(websiteId)?.name ?? websiteId
      : null;
    const safeSite = siteFilterName
      ? siteFilterName.replace(/[^a-z0-9]+/gi, "-").toLowerCase()
      : "all-sites";
    const stamp = new Date().toISOString().slice(0, 10);
    const filenameBase = `alerts-${safeSite}-${range}-${stamp}`;

    if (format === "csv") {
      const csv = rowsToCsv(rows);
      return new Response(csv, {
        status: 200,
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="${filenameBase}.csv"`,
          "cache-control": "no-store",
        },
      });
    }

    // Default: PDF
    const pdf = await renderAlertsPdf({
      rows,
      title: siteFilterName
        ? `Alerts — ${siteFilterName}`
        : "Alerts — all sites",
      subtitle: "Uptime monitoring incidents",
      rangeLabel: rangeLabel(range),
      includedTypes: types,
    });

    return new Response(pdf as BodyInit, {
      status: 200,
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `attachment; filename="${filenameBase}.pdf"`,
        "cache-control": "no-store",
      },
    });
  } catch (e: any) {
    return NextResponse.json(
      { error: e?.message ?? "Failed to export alerts" },
      { status: 500 }
    );
  }
}

async function emptyResponse(
  format: string,
  nameBase: string,
  types: AlertType[],
  range: Range
) {
  if (format === "csv") {
    return new Response(rowsToCsv([]), {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${nameBase}.csv"`,
      },
    });
  }
  const pdf = await renderAlertsPdf({
    rows: [],
    title: "Alerts — empty",
    rangeLabel: rangeLabel(range),
    includedTypes: types,
  });
  return new Response(pdf as BodyInit, {
    status: 200,
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="${nameBase}.pdf"`,
    },
  });
}
