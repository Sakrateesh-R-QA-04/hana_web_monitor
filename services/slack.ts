/**
 * Tiny client for Slack incoming webhooks. Free, no SDK or auth
 * required — the webhook URL itself is the credential.
 *
 * Used by the long-down notifier to ping a channel when a route has
 * been continuously DOWN for the configured threshold (default 30 min).
 *
 * Setup:
 *   1. In Slack: Apps → Search "Incoming Webhooks" → Add to channel
 *   2. Copy the webhook URL (starts with https://hooks.slack.com/services/…)
 *   3. Set `SLACK_WEBHOOK_URL` in .env.local for a global default, OR
 *      set `websites.slack_webhook_url` per-site to override
 */

const FETCH_TIMEOUT_MS = 5_000;

/** "warning" = 30m–2h · "critical" = 2h–24h · "severe" = ≥24h. */
export type SeverityTier = "warning" | "critical" | "severe";

export type LongDownPayload = {
  websiteName: string;
  websiteUrl: string;
  websiteId: string;
  routePath: string;
  fullUrl: string;
  downSinceIso: string;
  downForMinutes: number;
  lastError: string | null;
  /** Public URL of this monitoring app (kept for future link blocks). */
  appUrl: string;
  // ── New, richer context ────────────────────────────────────────────
  /** Severity bucket derived from duration. */
  severity: SeverityTier;
  /** Pre-formatted human duration: "6d 4h 15m" or "47 min". */
  durationLabel: string;
  /** Of the site's currently-active routes, how many are DOWN right now. */
  siteRoutesDown: number;
  /** How many active routes the site has in total. */
  siteRoutesActive: number;
  /** Plain-English remediation hint matched off the error message. */
  errorHint: string | null;
};

/**
 * Bucket a duration in minutes into one of three severity tiers. Used
 * both for the headline emoji and the side-bar color so a 6-day outage
 * visually pops harder than a fresh-30-minute one.
 */
export function severityFor(durationMin: number): SeverityTier {
  if (durationMin >= 24 * 60) return "severe";
  if (durationMin >= 2 * 60) return "critical";
  return "warning";
}

/** Compact "6d 4h 15m" / "3h 22m" / "47 min". */
export function formatDurationLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0 || days > 0) parts.push(`${hours}h`);
  parts.push(`${mins}m`);
  return parts.join(" ");
}

/**
 * Map common monitoring failure shapes to a one-line "what to check next"
 * hint. Returns null when the error doesn't match any known pattern —
 * the caller should just omit the hint block in that case.
 */
export function errorHintFor(rawError: string | null): string | null {
  if (!rawError) return null;
  const e = rawError.toLowerCase();
  if (/timeout after \d+/i.test(rawError) || /etimedout|timed out/.test(e)) {
    return "Origin took too long to respond. Check server CPU, DB locks, or a slow upstream API.";
  }
  if (/getaddrinfo|enotfound|eai_again/.test(e)) {
    return "DNS lookup failed for this host. Verify DNS records and that the domain still resolves.";
  }
  if (/econnrefused/.test(e)) {
    return "Connection refused — the origin isn't accepting connections. Service likely crashed or a firewall is blocking us.";
  }
  if (/econnreset|socket hang up/.test(e)) {
    return "Connection reset by peer. Origin closed the connection mid-response — usually a crash or restart.";
  }
  if (/cert.*(expired|invalid)|certificate has expired|self.signed/i.test(e)) {
    return "TLS certificate problem. Check expiry and the chain — `openssl s_client -connect host:443` will show details.";
  }
  // HTTP status patterns from the monitor's "HTTP 503" style messages.
  const httpMatch = rawError.match(/\b(5\d\d|4\d\d)\b/);
  if (httpMatch) {
    const code = httpMatch[1];
    if (code.startsWith("5"))
      return `Origin returned HTTP ${code}. Application is up but erroring — check app logs.`;
    if (code === "404")
      return "Origin returned 404. Has the URL been removed or renamed?";
    if (code === "401" || code === "403")
      return `Origin returned HTTP ${code}. The page is auth-gated; the monitor needs an unauthenticated copy.`;
    return `Origin returned HTTP ${code}. Check what changed on the page.`;
  }
  return null;
}

/**
 * Resolve the effective Slack webhook URL.
 *
 * Priority:
 *   1. dbo.hwm_app_settings(name='slack_webhook_url')  — the value the user
 *      sets via the /dashboard/configuration page.
 *   2. SLACK_WEBHOOK_URL env var — pre-DB fallback for ops bootstrap.
 *
 * Returns null when neither is configured (notifications disabled).
 *
 * NOTE: Replaces the previous per-website override semantic. The
 * `websites.slack_webhook_url` column was dropped in migration 006;
 * Slack is now a single global setting.
 */
export async function getSlackWebhookUrl(): Promise<string | null> {
  // Dynamic import keeps the appSettings service out of any bundle
  // path where slack.ts is imported transitively but never called
  // (it's not heavy, but the dynamic-import discipline matches the
  // rest of the codebase).
  try {
    const { getSetting } = await import("@/services/appSettings");
    const fromDb = await getSetting("slack_webhook_url");
    if (fromDb) return fromDb;
  } catch (e) {
    // Don't blow up the long-down notifier if app_settings is
    // unreachable — fall through to the env var.
    console.warn("[slack] failed to read app_settings, falling back to env", e);
  }
  const env = process.env.SLACK_WEBHOOK_URL?.trim();
  return env || null;
}

/**
 * @deprecated Use `getSlackWebhookUrl()` instead. Retained for one
 * release so callers that still pass a per-site arg compile cleanly;
 * the arg is now ignored and only the global resolver runs.
 */
export async function resolveWebhookUrl(
  _perSite: string | null = null
): Promise<string | null> {
  return getSlackWebhookUrl();
}

/**
 * POST a Block Kit message to the given webhook URL. Returns true on 2xx,
 * false on any failure — caller decides whether to retry / mark notified.
 *
 * 5-second timeout so a flaky Slack endpoint can't pin the worker.
 */
async function postToWebhook(
  webhookUrl: string,
  body: Record<string, unknown>
): Promise<{ ok: boolean; error: string | null }> {
  try {
    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return {
        ok: false,
        error: `Slack returned HTTP ${res.status}: ${text.slice(0, 200)}`,
      };
    }
    return { ok: true, error: null };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? "Slack POST failed" };
  }
}

/**
 * Send the "route has been DOWN for ≥threshold minutes" alert.
 *
 * Block Kit layout:
 *   1. Header — severity emoji + site + duration
 *   2. Two-column context (route, URL, down since, total downtime)
 *   3. Site-impact line — "3 of 484 active routes are DOWN right now"
 *   4. Last error block (only when an error message exists)
 *   5. Remediation hint (only when the error matches a known pattern)
 *   6. Footer context — channel-noise minimiser
 *
 * No "View incident" button — the calling Slack message text plus the
 * URL field already give a one-click jump to the failing page.
 */
export async function sendLongDownAlert(
  webhookUrl: string,
  payload: LongDownPayload
): Promise<{ ok: boolean; error: string | null }> {
  const sinceLocal = new Date(payload.downSinceIso).toLocaleString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  // Severity → emoji + headline word. The fallback `text` field is what
  // Slack uses for notifications and the channel preview; it must be
  // self-contained because mobile push doesn't render Block Kit.
  const sev = payload.severity;
  const emoji = sev === "severe" ? "💀" : sev === "critical" ? "🔥" : "🚨";
  const headlineLabel =
    sev === "severe" ? "EXTENDED OUTAGE" : sev === "critical" ? "CRITICAL" : "ROUTE DOWN";

  const fallbackText = `${emoji} ${payload.websiteName} ${payload.routePath} has been DOWN for ${payload.durationLabel} (since ${sinceLocal} UTC).`;

  // Slack header text is plain_text, capped at 150 chars. We pre-trim
  // long site names so the format stays predictable.
  const trimmedName = payload.websiteName.slice(0, 60);
  const headerText = `${emoji} ${headlineLabel} · ${trimmedName} · ${payload.durationLabel}`;

  // ── Site impact line ── e.g. "3 of 484 routes DOWN on this site"
  const impactPct = payload.siteRoutesActive
    ? Math.round((payload.siteRoutesDown / payload.siteRoutesActive) * 100)
    : 0;
  const impactLine =
    payload.siteRoutesDown <= 1
      ? `*Site impact:* This is the only currently-DOWN route on \`${payload.websiteName}\` (${payload.siteRoutesActive} active routes).`
      : `*Site impact:* ${payload.siteRoutesDown} of ${payload.siteRoutesActive} active routes DOWN on \`${payload.websiteName}\` (${impactPct}%).`;

  const blocks: Array<Record<string, unknown>> = [
    {
      type: "header",
      text: { type: "plain_text", text: headerText.slice(0, 150), emoji: true },
    },
    {
      type: "section",
      fields: [
        {
          type: "mrkdwn",
          text: `*Site*\n<${payload.websiteUrl}|${payload.websiteName}>`,
        },
        {
          type: "mrkdwn",
          text: `*Route*\n\`${payload.routePath}\``,
        },
        {
          type: "mrkdwn",
          text: `*Down since*\n${sinceLocal} UTC`,
        },
        {
          type: "mrkdwn",
          text: `*Total downtime*\n${payload.durationLabel} (${payload.downForMinutes} min)`,
        },
      ],
    },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*URL being checked*\n<${payload.fullUrl}>`,
      },
    },
    {
      type: "section",
      text: { type: "mrkdwn", text: impactLine },
    },
  ];

  if (payload.lastError) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*Last error*\n\`${payload.lastError.slice(0, 300)}\``,
      },
    });
  }
  if (payload.errorHint) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `:bulb: *Likely cause*\n${payload.errorHint}`,
      },
    });
  }

  blocks.push({
    type: "context",
    elements: [
      {
        type: "mrkdwn",
        text: `Hana Web Monitor · alert auto-generated after ${payload.downForMinutes} min DOWN`,
      },
    ],
  });

  return postToWebhook(webhookUrl, { text: fallbackText, blocks });
}

/** One row inside a site-level digest. */
export type DigestItem = {
  routePath: string;
  fullUrl: string;
  downSinceIso: string;
  downForMinutes: number;
  durationLabel: string;
  severity: SeverityTier;
  lastError: string | null;
  errorHint: string | null;
};

export type SiteDigestPayload = {
  websiteName: string;
  websiteUrl: string;
  websiteId: string;
  siteRoutesActive: number;
  siteRoutesDown: number;
  /** Severity of the worst route (longest DOWN). Drives the headline emoji. */
  severity: SeverityTier;
  /** Pre-formatted duration of the longest-down route. */
  oldestDurationLabel: string;
  /** Per-route entries, sorted longest-down first by the caller. */
  items: DigestItem[];
  appUrl: string;
};

/** Cap how many routes we list before truncating with "...and N more". */
const MAX_ITEMS_IN_DIGEST = 10;

/**
 * Send ONE consolidated message per site listing every route that's
 * been DOWN past the threshold. This replaces the old per-route alert
 * style — when a whole site goes DOWN we now get one message, not 75.
 *
 * Layout:
 *   1. Header — severity emoji + site + "N routes DOWN"
 *   2. Site-impact summary (X of Y routes DOWN, longest-down duration)
 *   3. Per-route list (top MAX_ITEMS_IN_DIGEST):
 *        `/categories/foo  ·  6d 4h  ·  Timeout after 15000ms`
 *   4. "...and N more" if truncated
 *   5. Common error hint (only if all listed routes share one)
 *   6. Context footer
 */
export async function sendSiteDownDigest(
  webhookUrl: string,
  payload: SiteDigestPayload
): Promise<{ ok: boolean; error: string | null }> {
  const sev = payload.severity;
  const emoji = sev === "severe" ? "💀" : sev === "critical" ? "🔥" : "🚨";
  const headline =
    sev === "severe"
      ? "EXTENDED OUTAGE"
      : sev === "critical"
        ? "CRITICAL"
        : "ROUTES DOWN";

  const count = payload.items.length;
  const trimmedName = payload.websiteName.slice(0, 60);
  const headerText =
    count === 1
      ? `${emoji} ${headline} · ${trimmedName} · ${payload.oldestDurationLabel}`
      : `${emoji} ${headline} · ${trimmedName} · ${count} routes DOWN`;

  const fallbackText = `${emoji} ${count} route${count === 1 ? "" : "s"} DOWN on ${payload.websiteName} (longest: ${payload.oldestDurationLabel}).`;

  // Site impact summary line — same shape regardless of route count.
  const impactPct = payload.siteRoutesActive
    ? Math.round((payload.siteRoutesDown / payload.siteRoutesActive) * 100)
    : 0;
  const impactLine =
    payload.siteRoutesDown <= 1
      ? `*Site:* <${payload.websiteUrl}|${payload.websiteName}>  ·  ${payload.siteRoutesDown} of ${payload.siteRoutesActive} active routes DOWN`
      : `*Site:* <${payload.websiteUrl}|${payload.websiteName}>  ·  ${payload.siteRoutesDown} of ${payload.siteRoutesActive} active routes DOWN (${impactPct}%)  ·  longest down ${payload.oldestDurationLabel}`;

  // Per-route list — Slack hard-caps section text at 3000 chars, so we
  // truncate to MAX_ITEMS_IN_DIGEST and add a "...N more" footer line.
  const visible = payload.items.slice(0, MAX_ITEMS_IN_DIGEST);
  const hidden = payload.items.length - visible.length;

  const routeListText = visible
    .map((item) => {
      const errorBit = item.lastError
        ? ` · \`${item.lastError.slice(0, 80)}\``
        : "";
      return `• \`${item.routePath}\`  ·  *${item.durationLabel}*${errorBit}`;
    })
    .join("\n");

  // Pick a common hint to surface — if every listed route shares the
  // same hint, show it once; otherwise omit (mixed errors get noisy).
  const hints = new Set(
    visible.map((i) => i.errorHint).filter(Boolean) as string[]
  );
  const commonHint = hints.size === 1 ? Array.from(hints)[0] : null;

  const blocks: Array<Record<string, unknown>> = [
    {
      type: "header",
      text: { type: "plain_text", text: headerText.slice(0, 150), emoji: true },
    },
    {
      type: "section",
      text: { type: "mrkdwn", text: impactLine },
    },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text:
          count === 1
            ? `*Failing route*\n${routeListText}`
            : `*Failing routes (worst first)*\n${routeListText}`,
      },
    },
  ];

  if (hidden > 0) {
    blocks.push({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `…and *${hidden}* more route${hidden === 1 ? "" : "s"} not shown. Open the dashboard for the full list.`,
        },
      ],
    });
  }

  if (commonHint) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `:bulb: *Likely cause (all affected routes)*\n${commonHint}`,
      },
    });
  }

  blocks.push({
    type: "context",
    elements: [
      {
        type: "mrkdwn",
        text: `Hana Web Monitor · ${count} alert${count === 1 ? "" : "s"} consolidated into this message`,
      },
    ],
  });

  return postToWebhook(webhookUrl, { text: fallbackText, blocks });
}

/**
 * Payload for the per-sweep "immediate HTTP error" Slack message.
 *
 * Fired from inside the monitor sweep when one or more routes have
 * just transitioned UP → DOWN AND the failure was an HTTP 4xx/5xx
 * response (not a timeout/DNS/network error). The sweep collects all
 * such transitions across all its concurrent worker pools and emits
 * ONE consolidated message per sweep, grouped by site.
 *
 * Triggering is still gated by `websites.alert_threshold` because we
 * reuse the existing fireAlert = "DOWN" path — a single bad probe
 * doesn't fire; we wait for N consecutive bad probes (default 2).
 */
export type ImmediateDownPayload = {
  sites: Array<{
    websiteName: string;
    websiteUrl: string;
    routes: Array<{
      path: string;
      fullUrl: string;
      statusCode: number;
      errorMessage: string | null;
    }>;
  }>;
};

/**
 * Send the immediate-error grouped Slack message — visually unified
 * with sendDowntimeReportMessage so the channel reads consistently:
 *
 *   header   →  "🔥 Critical Error" (any 5xx in batch)
 *               "🚨 Downtime Error" (only 4xx in batch)
 *   subhead  →  "{N} routes DOWN across {M} sites · just now"
 *   section  →  numbered per-site list, each entry:
 *                 *i.* *<url|name>* — `host`
 *                 N routes returned HTTP errors:
 *                 ↳ <fullUrl|host/path> — HTTP {code}
 *   footer   →  "Hana Web Monitor · immediate alert · triggered by HTTP 4xx/5xx"
 *
 * No PDF button — immediate alerts don't carry a PDF; the long-down
 * notifier owns that flow. The format otherwise mirrors the downtime
 * template line-for-line.
 *
 * Bounded volume: caps at 10 sites × 5 routes per site to stay under
 * Slack's 3000-char section limit, with "…and N more" footnotes when
 * a bigger outage pushes past the cap.
 */
export async function sendImmediateDownGroupedMessage(
  webhookUrl: string,
  payload: ImmediateDownPayload
): Promise<{ ok: boolean; error: string | null }> {
  const SITES_CAP = 10;
  const ROUTES_PER_SITE_CAP = 5;

  const totalRoutes = payload.sites.reduce((acc, s) => acc + s.routes.length, 0);
  const totalSites = payload.sites.length;
  if (totalRoutes === 0) return { ok: true, error: null };

  // Severity → same emoji + label mapping the downtime template uses.
  // Any 5xx in the batch → critical (server-side bad); else (4xx only)
  // → downtime (route-level errors but not a server crash).
  const hasFive = payload.sites.some((s) =>
    s.routes.some((r) => r.statusCode >= 500 && r.statusCode <= 599)
  );
  const emoji = hasFive ? "🔥" : "🚨";
  const headlineLabel = hasFive ? "Critical Error" : "Downtime Error";

  const routesNoun = totalRoutes === 1 ? "route" : "routes";
  const sitesNoun = totalSites === 1 ? "site" : "sites";
  const headerText = `${emoji} ${headlineLabel}`;
  const subheaderText = `${totalRoutes} ${routesNoun} DOWN across ${totalSites} ${sitesNoun} · just now`;
  const fallbackText = `${emoji} ${headlineLabel}: ${subheaderText}`;

  const visibleSites = payload.sites.slice(0, SITES_CAP);
  const hiddenSites = totalSites - visibleSites.length;

  function shortRoute(fullUrl: string): string {
    try {
      const u = new URL(fullUrl);
      return `${u.host}${u.pathname}${u.search}`;
    } catch {
      return fullUrl;
    }
  }
  function hostOf(url: string): string {
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  }

  const siteListText = visibleSites
    .map((s, i) => {
      const visibleRoutes = s.routes.slice(0, ROUTES_PER_SITE_CAP);
      const hiddenRoutes = s.routes.length - visibleRoutes.length;
      const head = `*${i + 1}.* *<${s.websiteUrl}|${s.websiteName}>* — \`${hostOf(s.websiteUrl)}\``;
      const summary = `${s.routes.length} route${s.routes.length === 1 ? "" : "s"} returned HTTP errors:`;
      const routes = visibleRoutes
        .map(
          (r) =>
            `↳ <${r.fullUrl}|${shortRoute(r.fullUrl)}> — HTTP ${r.statusCode}${
              r.errorMessage && r.errorMessage !== `HTTP ${r.statusCode}`
                ? ` (${r.errorMessage.slice(0, 80)})`
                : ""
            }`
        )
        .join("\n");
      const more =
        hiddenRoutes > 0
          ? `\n…and ${hiddenRoutes} more route${hiddenRoutes === 1 ? "" : "s"} on this site`
          : "";
      return [head, summary, routes].join("\n") + more;
    })
    .join("\n\n");

  const blocks: Array<Record<string, unknown>> = [
    {
      type: "header",
      text: { type: "plain_text", text: headerText, emoji: true },
    },
    {
      type: "context",
      elements: [{ type: "mrkdwn", text: `*${subheaderText}*` }],
    },
    {
      type: "section",
      text: { type: "mrkdwn", text: `*Affected Sites*\n\n${siteListText}` },
    },
  ];

  if (hiddenSites > 0) {
    blocks.push({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `…and *${hiddenSites}* more site${hiddenSites === 1 ? "" : "s"} also reporting fresh errors`,
        },
      ],
    });
  }

  blocks.push({
    type: "context",
    elements: [
      {
        type: "mrkdwn",
        text: `Hana Web Monitor · immediate alert · triggered by HTTP 4xx/5xx`,
      },
    ],
  });

  return postToWebhook(webhookUrl, { text: fallbackText, blocks });
}

/** Per-site summary item used in the report-link Slack message. */
export type ReportSiteSummary = {
  websiteName: string;
  websiteUrl: string;
  routesDown: number;
  routesActive: number;
  /** Pre-formatted duration of the longest-down route on this site. */
  longestDurationLabel: string;
  /** One representative DOWN route to show under the site line. The
   *  longest-down route is the right pick — it's the worst offender
   *  and matches the `longest X min` label above it. Optional so the
   *  Supabase impl doesn't have to populate it. */
  sampleRoute?: {
    path: string;
    fullUrl: string;
  } | null;
};

export type DowntimeReportNotice = {
  /** Severity of the worst route in the entire report — drives the emoji. */
  severity: SeverityTier;
  /** Inclusive period covered by the report. */
  windowStartIso: string;
  windowEndIso: string;
  /** Total DOWN routes across all sites. */
  totalRoutesDown: number;
  /** Per-site summary cards (top 5 by impact). */
  sites: ReportSiteSummary[];
  /** Signed URL to the uploaded PDF (time-limited). */
  pdfUrl: string;
  /** When the signed URL expires (for display in the message). */
  pdfExpiresIso: string;
};

/**
 * Send the "downtime report" notification — a short summary of what's
 * broken across all monitored sites in the past N minutes plus a link
 * to the full PDF report. Replaces the old per-site Block Kit digest.
 *
 * Channel-level noise: ONE message per report run, regardless of how
 * many sites or routes are affected.
 */
export async function sendDowntimeReportMessage(
  webhookUrl: string,
  notice: DowntimeReportNotice
): Promise<{ ok: boolean; error: string | null }> {
  const sev = notice.severity;
  // Severity → header label mapping. Per spec, the headline collapses
  // to one of two states for clarity:
  //   warning (30m–2h)        → "Downtime Error"
  //   critical (2h–24h) or
  //   severe   (≥24h)         → "Critical Error"
  // Emojis still vary across all three tiers so visual scanning of
  // the channel still reveals "this one is worse".
  const emoji = sev === "severe" ? "💀" : sev === "critical" ? "🔥" : "🚨";
  const headlineLabel =
    sev === "warning" ? "Downtime Error" : "Critical Error";

  const sitesAffected = notice.sites.length;
  const routesNoun = notice.totalRoutesDown === 1 ? "route" : "routes";
  const sitesNoun = sitesAffected === 1 ? "site" : "sites";

  // Header is just the two-state label. Slack header blocks are
  // plain_text only, so we keep the emoji inline.
  const headerText = `${emoji} ${headlineLabel}`;
  const subheaderText = `${notice.totalRoutesDown} ${routesNoun} DOWN across ${sitesAffected} ${sitesNoun}`;

  const fallbackText = `${emoji} ${headlineLabel}: ${subheaderText}. PDF: ${notice.pdfUrl}`;

  // Per-site list — top 5 by impact (caller pre-sorted). Each site
  // gets three lines: numbered name, stats, and one representative
  // route. We use Slack mrkdwn link syntax so the route is clickable
  // but the rendered text stays compact ("host/path" not the full URL).
  const visibleSites = notice.sites.slice(0, 5);
  const hiddenSites = notice.sites.length - visibleSites.length;

  function shortenRouteUrl(fullUrl: string): string {
    try {
      const u = new URL(fullUrl);
      return `${u.host}${u.pathname}${u.search}`;
    } catch {
      return fullUrl;
    }
  }
  function hostOf(url: string): string {
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  }

  const siteListText = visibleSites
    .map((s, i) => {
      const pct = s.routesActive
        ? Math.round((s.routesDown / s.routesActive) * 100)
        : 0;
      const headLine = `*${i + 1}.* *<${s.websiteUrl}|${s.websiteName}>* — \`${hostOf(s.websiteUrl)}\``;
      const statsLine = `${s.routesDown}/${s.routesActive} routes DOWN${
        s.routesActive ? ` (${pct}%)` : ""
      }  ·  longest ${s.longestDurationLabel}`;
      const routeLine = s.sampleRoute
        ? `↳ <${s.sampleRoute.fullUrl}|${shortenRouteUrl(s.sampleRoute.fullUrl)}>`
        : null;
      return [headLine, statsLine, routeLine].filter(Boolean).join("\n");
    })
    .join("\n\n");

  const pdfExpires = new Date(notice.pdfExpiresIso).toLocaleString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  const blocks: Array<Record<string, unknown>> = [
    {
      type: "header",
      text: { type: "plain_text", text: headerText.slice(0, 150), emoji: true },
    },
    {
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `*${subheaderText}*`,
        },
      ],
    },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*Affected Sites*\n\n${siteListText}`,
      },
    },
  ];

  if (hiddenSites > 0) {
    blocks.push({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `…and *${hiddenSites}* more site${hiddenSites === 1 ? "" : "s"} in the report.`,
        },
      ],
    });
  }

  blocks.push({
    type: "actions",
    elements: [
      {
        type: "button",
        text: {
          type: "plain_text",
          text: "Download PDF",
          emoji: false,
        },
        url: notice.pdfUrl,
        style: "primary",
      },
    ],
  });

  blocks.push({
    type: "context",
    elements: [
      {
        type: "mrkdwn",
        text: `Hana Web Monitor · link valid until ${pdfExpires} UTC`,
      },
    ],
  });

  return postToWebhook(webhookUrl, { text: fallbackText, blocks });
}

/**
 * "Hi from your monitoring app" — used by the Test button on the Edit
 * Website modal so admins can verify a webhook URL works without
 * waiting for a real outage.
 */
export async function sendTestPing(
  webhookUrl: string,
  websiteName: string
): Promise<{ ok: boolean; error: string | null }> {
  return postToWebhook(webhookUrl, {
    text: `✅ Test ping from Hana Web Monitor for ${websiteName}. Notifications are configured correctly.`,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `:white_check_mark: *Test ping from Hana Web Monitor*\nNotifications for *${websiteName}* are configured correctly. You'll see real alerts here when a route stays DOWN for 30+ minutes.`,
        },
      },
    ],
  });
}
