/**
 * MSSQL implementation of the long-down notifier daemon tick.
 * Mirrors `services/longDownNotifier.supabase.ts` line-for-line, with
 * data access through Kysely's `db` instead of Supabase queries.
 *
 * Storage goes through `lib/storage` (backend-aware via STORAGE_BACKEND),
 * so PDF upload and signed-URL generation route to either Supabase
 * Storage or our filesystem-backed storage with HMAC-signed URLs.
 *
 * No `sb` parameter — alerts are now in MSSQL too, so this impl is
 * fully self-contained.
 */
import { db } from "@/db";
import {
  sendDowntimeReportMessage,
  getSlackWebhookUrl,
  severityFor,
  formatDurationLabel,
  type ReportSiteSummary,
} from "@/services/slack";
import {
  renderDowntimePdf,
  type DowntimeReportInput,
  type DowntimeSiteEntry,
} from "@/services/downtimePdf";

const DOWN_THRESHOLD_MINUTES = Math.max(
  1,
  Number(process.env.SLACK_DOWN_THRESHOLD_MINUTES) || 30
);
const MAX_ALERTS_PER_REPORT = 200;
const REPORT_BUCKET = "downtime-reports";
const SIGNED_URL_TTL_SECONDS = 7 * 24 * 60 * 60;

function fullUrl(base: string, path: string): string {
  try {
    return new URL(path, base).toString();
  } catch {
    return base.replace(/\/+$/, "") + (path.startsWith("/") ? path : `/${path}`);
  }
}

export async function notifyLongDownAlerts(): Promise<{
  considered: number;
  sent: number;
  failed: number;
}> {
  // Threshold rule — alert raised this long ago and still open.
  const cutoffIso = new Date(
    Date.now() - DOWN_THRESHOLD_MINUTES * 60_000
  ).toISOString();

  // Fetch candidate alerts: DOWN, never Slacked, older than the threshold.
  let candidates: Array<{
    id: number;
    route_id: string;
    message: string | null;
    created_at: string;
  }> = [];
  try {
    candidates = await db
      .selectFrom("hwm_alerts")
      .select(["id", "route_id", "message", "created_at"])
      .where("type", "=", "DOWN")
      .where("slack_notified_at", "is", null)
      .where("created_at", "<", cutoffIso)
      .orderBy("created_at", "asc")
      .offset(0)
      .fetch(MAX_ALERTS_PER_REPORT)
      .execute();
  } catch (error) {
    console.error("[slack] failed to fetch DOWN candidates", error);
    return { considered: 0, sent: 0, failed: 0 };
  }
  if (candidates.length === 0) {
    return { considered: 0, sent: 0, failed: 0 };
  }

  // Bulk fetch routes + websites referenced by the candidates.
  const routeIds = Array.from(new Set(candidates.map((c) => c.route_id)));
  const routes = await db
    .selectFrom("hwm_routes")
    .select(["id", "path", "website_id", "last_status"])
    .where("id", "in", routeIds)
    .execute();
  const routeMap = new Map(routes.map((r) => [r.id, r]));

  const websiteIds = Array.from(new Set(routes.map((r) => r.website_id)));
  const websites = await db
    .selectFrom("hwm_websites")
    .select(["id", "name", "base_url", "is_active"])
    .where("id", "in", websiteIds)
    .execute();
  const websiteMap = new Map(websites.map((w) => [w.id, w]));

  // Site-impact stats per affected site. MSSQL doesn't have the
  // 1000-row response cap, so a single grouped query suffices.
  const siteImpact = new Map<string, { active: number; down: number }>();
  for (const wid of websiteIds) siteImpact.set(wid, { active: 0, down: 0 });
  try {
    const siteRouteRows = await db
      .selectFrom("hwm_routes")
      .select(["website_id", "last_status"])
      .where("website_id", "in", websiteIds)
      .where("is_active", "=", true)
      .execute();
    for (const r of siteRouteRows) {
      const tally = siteImpact.get(r.website_id);
      if (!tally) continue;
      tally.active++;
      if (r.last_status === "DOWN") tally.down++;
    }
  } catch (error) {
    console.error("[slack] site-impact fetch failed", error);
  }

  // Group candidates by website.
  type SiteBucket = {
    website: NonNullable<ReturnType<typeof websiteMap.get>>;
    alerts: typeof candidates;
  };
  const buckets = new Map<string, SiteBucket>();

  for (const a of candidates) {
    const r = routeMap.get(a.route_id);
    if (!r) continue;
    if (r.last_status !== "DOWN") {
      // Route already recovered — stamp so we never reconsider this row.
      try {
        await db
          .updateTable("hwm_alerts")
          .set({ slack_notified_at: new Date() })
          .where("id", "=", a.id)
          .execute();
      } catch {
        /* swallow — we'll re-evaluate on the next tick */
      }
      continue;
    }
    const w = websiteMap.get(r.website_id);
    if (!w || !w.is_active) continue;

    const bucket = buckets.get(w.id) ?? { website: w, alerts: [] };
    bucket.alerts.push(a);
    buckets.set(w.id, bucket);
  }

  // Resolve the single global webhook URL (app_settings → env fallback).
  // Per-site overrides were removed in migration 006; Slack is now a
  // single channel for the whole fleet.
  const globalWebhook = await getSlackWebhookUrl();
  if (!globalWebhook) {
    return { considered: 0, sent: 0, failed: 0 };
  }
  const distinctWebhooks = new Set<string>([globalWebhook]);

  // Bulk atomic claim — stamp every pending alert in one UPDATE
  // conditional on still being NULL. Whoever wins the race for each
  // row is the one who gets to send it. Use OUTPUT INSERTED.id to
  // discover which rows we actually claimed.
  const claimStamp = new Date();
  const claimStampIso = claimStamp.toISOString();
  const allAlertIds = Array.from(buckets.values())
    .flatMap((b) => b.alerts)
    .slice(0, MAX_ALERTS_PER_REPORT)
    .map((a) => a.id);

  if (allAlertIds.length === 0) {
    return { considered: 0, sent: 0, failed: 0 };
  }

  let claimedRows: Array<{ id: number }> = [];
  try {
    claimedRows = await db
      .updateTable("hwm_alerts")
      .set({ slack_notified_at: claimStamp })
      .where("id", "in", allAlertIds)
      .where("slack_notified_at", "is", null)
      .output(["inserted.id"])
      .execute();
  } catch (error) {
    console.error("[slack] bulk claim failed", error);
    return { considered: 0, sent: 0, failed: 1 };
  }
  const claimedSet = new Set(claimedRows.map((c) => c.id));
  if (claimedSet.size === 0) {
    return { considered: 0, sent: 0, failed: 0 };
  }

  // Build the report from the alerts we claimed.
  const reportSites: DowntimeSiteEntry[] = [];
  const summarySites: ReportSiteSummary[] = [];
  for (const [websiteId, bucket] of buckets) {
    const claimedForSite = bucket.alerts.filter((a) => claimedSet.has(a.id));
    if (claimedForSite.length === 0) continue;

    const routeEntries = claimedForSite
      .map((a) => {
        const r = routeMap.get(a.route_id)!;
        const downForMinutes = Math.floor(
          (Date.now() - new Date(a.created_at).getTime()) / 60_000
        );
        return {
          routePath: r.path,
          fullUrl: fullUrl(bucket.website.base_url, r.path),
          downSinceIso: a.created_at,
          downForMinutes,
          lastError: a.message,
        };
      })
      .sort((a, b) => b.downForMinutes - a.downForMinutes);

    const longestMin = routeEntries[0]?.downForMinutes ?? 0;
    const impact = siteImpact.get(websiteId) ?? { active: 0, down: 0 };

    // Suppress sites whose impact rounds to 0% (i.e. the Slack template
    // would render "0% · longest X min"). Single-route failures on
    // 500-route sites are below the alerting noise floor — they're
    // still recorded as alerts in the DB and still claimed (so we
    // don't re-evaluate them next tick), they just don't surface in
    // the Slack report or the PDF.
    const pct = impact.active
      ? Math.round((impact.down / impact.active) * 100)
      : 0;
    if (pct === 0) {
      console.log(
        `[long-down] suppressed ${bucket.website.name}: ${impact.down}/${impact.active} routes DOWN (<1% impact)`
      );
      continue;
    }

    reportSites.push({
      websiteId,
      websiteName: bucket.website.name,
      websiteUrl: bucket.website.base_url,
      routesActive: impact.active,
      routesDown: impact.down,
      routes: routeEntries,
    });

    // Surface ONE representative DOWN route in the Slack message —
    // the longest-down one, which matches the `longest X min` label
    // on the same line and is the most actionable for a triager.
    const top = routeEntries[0];
    summarySites.push({
      websiteName: bucket.website.name,
      websiteUrl: bucket.website.base_url,
      routesDown: impact.down,
      routesActive: impact.active,
      longestDurationLabel: formatDurationLabel(longestMin),
      sampleRoute: top
        ? { path: top.routePath, fullUrl: top.fullUrl }
        : null,
    });
  }

  // If every candidate site got suppressed (e.g., 4 single-route
  // failures all under 1%), there's nothing meaningful to send. The
  // alert rows are already claimed so this isn't wasted work — it's
  // an explicit "noise floor" exit.
  if (reportSites.length === 0) {
    console.log(
      `[long-down] all candidate sites below 1% impact — no Slack/PDF sent (${claimedSet.size} alert(s) claimed)`
    );
    return { considered: claimedSet.size, sent: 0, failed: 0 };
  }

  // Worst-first ordering for the PDF and the summary list.
  reportSites.sort(
    (a, b) =>
      (b.routes[0]?.downForMinutes ?? 0) - (a.routes[0]?.downForMinutes ?? 0)
  );
  summarySites.sort((a, b) => b.routesDown - a.routesDown);

  const totalRoutesDown = reportSites.reduce(
    (acc, s) => acc + s.routes.length,
    0
  );
  const overallLongestMin = reportSites.reduce(
    (acc, s) => Math.max(acc, s.routes[0]?.downForMinutes ?? 0),
    0
  );
  const overallSeverity = severityFor(overallLongestMin);

  // Render the PDF.
  const windowEndIso = new Date().toISOString();
  const windowStartIso = reportSites
    .flatMap((s) => s.routes)
    .reduce(
      (acc, r) => (r.downSinceIso < acc ? r.downSinceIso : acc),
      windowEndIso
    );

  const pdfInput: DowntimeReportInput = {
    windowStartIso,
    windowEndIso,
    sites: reportSites,
  };

  let pdfBuf: Buffer;
  try {
    pdfBuf = await renderDowntimePdf(pdfInput);
  } catch (e) {
    console.error("[slack] PDF render failed; releasing claim", e);
    await releaseClaim(Array.from(claimedSet), claimStampIso);
    return { considered: claimedSet.size, sent: 0, failed: 1 };
  }

  // ── Storage: backend-aware via lib/storage ────────────────────────
  // STORAGE_BACKEND picks Supabase or filesystem. The signed URL shape
  // differs (Supabase CDN vs /api/storage/* with HMAC token); both are
  // equally usable in Slack.
  const filePath = `${windowEndIso.replace(/[:.]/g, "-")}.pdf`;
  const { uploadFile, getSignedUrl } = await import("@/lib/storage");
  try {
    await uploadFile(REPORT_BUCKET, filePath, pdfBuf, {
      contentType: "application/pdf",
      upsert: false,
    });
  } catch (upErr) {
    console.error("[slack] PDF upload failed; releasing claim", upErr);
    await releaseClaim(Array.from(claimedSet), claimStampIso);
    return { considered: claimedSet.size, sent: 0, failed: 1 };
  }

  const signedUrl = await getSignedUrl(
    REPORT_BUCKET,
    filePath,
    SIGNED_URL_TTL_SECONDS
  );
  if (!signedUrl) {
    console.error("[slack] PDF signed-URL failed; releasing claim");
    await releaseClaim(Array.from(claimedSet), claimStampIso);
    return { considered: claimedSet.size, sent: 0, failed: 1 };
  }
  const signed = { signedUrl };

  // Send one message per distinct webhook.
  const expiresIso = new Date(
    Date.now() + SIGNED_URL_TTL_SECONDS * 1000
  ).toISOString();

  let sent = 0;
  let failed = 0;
  for (const webhookUrl of distinctWebhooks) {
    const result = await sendDowntimeReportMessage(webhookUrl, {
      severity: overallSeverity,
      windowStartIso,
      windowEndIso,
      totalRoutesDown,
      sites: summarySites,
      pdfUrl: signed.signedUrl,
      pdfExpiresIso: expiresIso,
    });
    if (result.ok) {
      sent++;
    } else {
      failed++;
      console.error(`[slack] notice send failed: ${result.error}`);
    }
  }

  if (failed > 0 && sent === 0) {
    await releaseClaim(Array.from(claimedSet), claimStampIso);
  }

  console.log(
    `[slack] downtime report — ${claimedSet.size} alerts across ${reportSites.length} sites — ${sent} channel(s) notified, ${failed} failed`
  );
  return { considered: claimedSet.size, sent, failed };
}

/**
 * Set slack_notified_at back to NULL on rows we previously stamped,
 * but only on rows that still hold OUR exact stamp. Protects against
 * a race where another process re-claimed a released row.
 */
async function releaseClaim(
  alertIds: number[],
  claimStampIso: string
): Promise<void> {
  if (alertIds.length === 0) return;
  try {
    await db
      .updateTable("hwm_alerts")
      .set({ slack_notified_at: null })
      .where("id", "in", alertIds)
      .where("slack_notified_at", "=", claimStampIso)
      .execute();
  } catch (e) {
    console.error("[slack] release-claim failed", e);
  }
}
