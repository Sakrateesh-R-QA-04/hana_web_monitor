/**
 * Periodic check that finds DOWN alerts which have been open for 30+
 * minutes without a corresponding RECOVERED alert, and posts a single
 * DOWNTIME REPORT to Slack covering everything that's broken.
 *
 * Notification model — a deliberate change from the old per-route alerts:
 *   - All currently-DOWN long-down alerts are aggregated into ONE PDF.
 *   - The PDF is uploaded to a private Supabase Storage bucket
 *     (`downtime-reports`) and turned into a 7-day signed URL.
 *   - One Slack message goes out per report run with a short summary
 *     and a "Download full PDF report" button.
 *   - Every alert included in the report is stamped via
 *     `slack_notified_at` so it's never re-included.
 *
 * Wiring: called from `lib/cronDaemon.ts` once a minute. No-ops when
 * neither SLACK_WEBHOOK_URL nor any per-site override is configured.
 *
 * Concurrency safety: the same atomic-claim pattern used previously —
 * we set `slack_notified_at` BEFORE generating/sending, and release the
 * stamp if the send fails. Two daemons running simultaneously will
 * partition the alerts between them rather than double-sending.
 */
import { createServiceClient } from "@/lib/supabase/server";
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

/** Default down-duration threshold before we ping Slack (minutes). */
const DOWN_THRESHOLD_MINUTES = Math.max(
  1,
  Number(process.env.SLACK_DOWN_THRESHOLD_MINUTES) || 30
);

/** Cap how many alerts we cover in a single report — protects PDF size
 *  and Slack list rendering. Anything beyond this gets a "...N more"
 *  footer in the channel message. */
const MAX_ALERTS_PER_REPORT = 200;

/** Storage bucket the daemon uploads PDFs to (created in migration 017). */
const REPORT_BUCKET = "downtime-reports";

/** How long the signed URL stays valid. Slack channels often hold links
 *  for days; 7d gives time-zone-spread teams a full week to look. */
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
  // Service-role client constructed locally — the cron daemon no longer
  // pre-builds one. Only this impl needs Supabase; the MSSQL twin pulls
  // through Kysely's `db`.
  const sb = createServiceClient();
  // The "site has been down for ≥30 min" rule lives here:
  //   alert.created_at < (now - SLACK_DOWN_THRESHOLD_MINUTES)
  // i.e. the DOWN was raised that long ago and is still open. Override
  // the 30 default with env var SLACK_DOWN_THRESHOLD_MINUTES.
  const cutoffIso = new Date(
    Date.now() - DOWN_THRESHOLD_MINUTES * 60_000
  ).toISOString();

  // Find DOWN alerts older than the threshold that haven't been Slacked,
  // and whose route is still DOWN. We also filter out alerts where a
  // RECOVERED alert exists for the same route after this DOWN — handled
  // by checking route.last_status === 'DOWN' below as a fast proxy
  // (RLS on alerts is read-only via service role, so we trust it).
  const { data: candidates, error } = await sb
    .from("alerts")
    .select("id, route_id, message, created_at, slack_notified_at")
    .eq("type", "DOWN")
    .is("slack_notified_at", null)
    .lt("created_at", cutoffIso)
    .order("created_at", { ascending: true })
    .limit(MAX_ALERTS_PER_REPORT); // hard cap on a single report's coverage

  if (error) {
    console.error("[slack] failed to fetch DOWN candidates", error);
    return { considered: 0, sent: 0, failed: 0 };
  }
  if (!candidates || candidates.length === 0) {
    return { considered: 0, sent: 0, failed: 0 };
  }

  // Resolve route + website for each candidate. One bulk fetch per table
  // keyed on the candidate IDs — avoids N+1.
  const routeIds = Array.from(new Set(candidates.map((c) => c.route_id)));
  const { data: routes } = await sb
    .from("routes")
    .select("id, path, website_id, last_status")
    .in("id", routeIds);
  const routeMap = new Map(
    (routes ?? []).map((r) => [r.id, r])
  );
  const websiteIds = Array.from(
    new Set((routes ?? []).map((r) => r.website_id))
  );
  const { data: websites } = await sb
    .from("websites")
    .select("id, name, base_url, is_active")
    .in("id", websiteIds);
  const websiteMap = new Map((websites ?? []).map((w) => [w.id, w]));

  // ── Site-impact stats — for each affected site, count active routes
  // and how many are currently DOWN. This is what powers the "3 of 484
  // routes DOWN" line in the Slack message and gives readers a feel
  // for blast radius before they click into the dashboard.
  //
  // We fetch per-site in parallel to bypass Supabase's 1000-row default
  // response cap. A blanket `.in("website_id", websiteIds)` would silently
  // truncate when the combined route count crosses 1000, producing wrong
  // impact counters (and thus wrong percentages) in the Slack message.
  const siteImpact = new Map<string, { active: number; down: number }>();
  for (const wid of websiteIds) siteImpact.set(wid, { active: 0, down: 0 });

  await Promise.all(
    websiteIds.map(async (websiteId) => {
      const PAGE_SIZE = 1000;
      const tally = siteImpact.get(websiteId);
      if (!tally) return;
      for (let offset = 0; ; offset += PAGE_SIZE) {
        const { data, error } = await sb
          .from("routes")
          .select("last_status")
          .eq("website_id", websiteId)
          .eq("is_active", true)
          .range(offset, offset + PAGE_SIZE - 1);
        if (error) {
          console.error(
            "[slack] site-impact fetch failed for",
            websiteId,
            error
          );
          break;
        }
        if (!data || data.length === 0) break;
        for (const r of data) {
          tally.active++;
          if (r.last_status === "DOWN") tally.down++;
        }
        if (data.length < PAGE_SIZE) break;
      }
    })
  );

  // ── Group candidates by website ─────────────────────────────────────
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
      await sb
        .from("alerts")
        .update({ slack_notified_at: new Date().toISOString() })
        .eq("id", a.id);
      continue;
    }
    const w = websiteMap.get(r.website_id);
    if (!w || !w.is_active) continue;

    const bucket = buckets.get(w.id) ?? { website: w, alerts: [] };
    bucket.alerts.push(a);
    buckets.set(w.id, bucket);
  }

  // ── Pick a webhook to deliver the report through ───────────────────
  // Single global URL resolved from app_settings (with env var fallback).
  // Per-site overrides were removed in migration 006 — one Slack channel
  // for the whole fleet now.
  const globalWebhook = await getSlackWebhookUrl();
  const distinctWebhooks = new Set<string>();
  if (globalWebhook) distinctWebhooks.add(globalWebhook);
  if (distinctWebhooks.size === 0) {
    // No webhook anywhere — skip the entire run. Don't stamp, so that
    // adding a webhook later picks up the existing alerts.
    return { considered: 0, sent: 0, failed: 0 };
  }

  // ── Bulk atomic claim across ALL sites ─────────────────────────────
  // Stamp every pending alert from every affected site in one UPDATE.
  // The rows that successfully transition NULL → stamp are this run's
  // payload. If a parallel daemon raced us, those rows just don't
  // appear in `claimedRows`.
  const claimStamp = new Date().toISOString();
  const allAlertIds = Array.from(buckets.values())
    .flatMap((b) => b.alerts)
    .slice(0, MAX_ALERTS_PER_REPORT)
    .map((a) => a.id);

  if (allAlertIds.length === 0) {
    return { considered: 0, sent: 0, failed: 0 };
  }

  const { data: claimedRows, error: claimErr } = await sb
    .from("alerts")
    .update({ slack_notified_at: claimStamp })
    .in("id", allAlertIds)
    .is("slack_notified_at", null)
    .select("id");

  if (claimErr) {
    console.error("[slack] bulk claim failed", claimErr);
    return { considered: 0, sent: 0, failed: 1 };
  }
  const claimedSet = new Set((claimedRows ?? []).map((c) => c.id));
  if (claimedSet.size === 0) {
    return { considered: 0, sent: 0, failed: 0 };
  }

  // Filter buckets down to the alerts we successfully claimed, drop
  // empty sites, and build the per-site report entries (sorted worst-
  // first by duration).
  const reportSites: DowntimeSiteEntry[] = [];
  const summarySites: ReportSiteSummary[] = [];
  for (const [websiteId, bucket] of buckets) {
    const claimedForSite = bucket.alerts.filter((a) => claimedSet.has(a.id));
    if (claimedForSite.length === 0) continue;

    const routes = claimedForSite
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

    const longestMin = routes[0]?.downForMinutes ?? 0;
    const impact = siteImpact.get(websiteId) ?? { active: 0, down: 0 };

    reportSites.push({
      websiteId,
      websiteName: bucket.website.name,
      websiteUrl: bucket.website.base_url,
      routesActive: impact.active,
      routesDown: impact.down,
      routes,
    });

    summarySites.push({
      websiteName: bucket.website.name,
      websiteUrl: bucket.website.base_url,
      routesDown: impact.down,
      routesActive: impact.active,
      longestDurationLabel: formatDurationLabel(longestMin),
    });
  }

  // Worst-first ordering for both the PDF and the Slack summary list.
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

  // ── Render and upload the PDF ──────────────────────────────────────
  const windowEndIso = new Date().toISOString();
  // Window start = oldest alert's created_at (so the PDF header reflects
  // the actual coverage rather than an arbitrary 30-min slice).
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
    await releaseClaim(Array.from(claimedSet), claimStamp);
    return { considered: claimedSet.size, sent: 0, failed: 1 };
  }

  // Backend-aware via lib/storage — STORAGE_BACKEND picks Supabase or
  // filesystem. The signed URL shape varies (Supabase CDN vs
  // /api/storage/* with HMAC token); both are equally usable in Slack.
  const filePath = `${windowEndIso.replace(/[:.]/g, "-")}.pdf`;
  const { uploadFile, getSignedUrl } = await import("@/lib/storage");
  try {
    await uploadFile(REPORT_BUCKET, filePath, pdfBuf, {
      contentType: "application/pdf",
      upsert: false,
    });
  } catch (upErr) {
    console.error("[slack] PDF upload failed; releasing claim", upErr);
    await releaseClaim(Array.from(claimedSet), claimStamp);
    return { considered: claimedSet.size, sent: 0, failed: 1 };
  }

  const signedUrl = await getSignedUrl(
    REPORT_BUCKET,
    filePath,
    SIGNED_URL_TTL_SECONDS
  );
  if (!signedUrl) {
    console.error("[slack] PDF signed-URL failed; releasing claim");
    await releaseClaim(Array.from(claimedSet), claimStamp);
    return { considered: claimedSet.size, sent: 0, failed: 1 };
  }
  const signed = { signedUrl };

  // ── Send ONE Slack message per distinct webhook ────────────────────
  // If every affected site shares the same webhook (the common case),
  // this is a single POST. If sites use different webhooks, each
  // channel gets the same overall report.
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
    // Every webhook failed — release the claim so the next tick retries.
    // (Partial success: we keep the stamps so we don't double-report
    //  the same alerts to the channels that did succeed.)
    await releaseClaim(Array.from(claimedSet), claimStamp);
  }

  console.log(
    `[slack] downtime report — ${claimedSet.size} alerts across ${reportSites.length} sites — ${sent} channel(s) notified, ${failed} failed`
  );
  return { considered: claimedSet.size, sent, failed };
}

/**
 * Set slack_notified_at back to NULL on rows we previously stamped, but
 * only on rows that still hold OUR exact stamp. This protects against
 * race conditions where another process re-claimed a released row.
 */
async function releaseClaim(
  // alerts.id is BIGINT IDENTITY — a number, not a string. Pre-existing
  // signature mismatch with how the caller built the array.
  alertIds: number[],
  claimStamp: string
): Promise<void> {
  if (alertIds.length === 0) return;
  const sb = createServiceClient();
  await sb
    .from("alerts")
    .update({ slack_notified_at: null })
    .in("id", alertIds)
    .eq("slack_notified_at", claimStamp);
}
