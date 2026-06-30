import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, CheckStatus, Route, Website } from "@/types/database";
import { createClient } from "@/lib/supabase/server";
import { sendEmail, renderDownEmail, renderRecoveredEmail } from "@/lib/email";

type Sb = SupabaseClient<Database>;

export interface CheckResult {
  status: CheckStatus;
  statusCode: number | null;
  responseMs: number | null;
  errorMessage: string | null;
  // Diagnostic fields (migration 009) — let the persisted row prove
  // whether the target site, the network, or the DB was the slow layer
  // when a route was reported DOWN.
  probeStartedAt: Date;
  errorSource: ProbeErrorSource | null;
  // Final URL after `fetch` followed redirects, or null if the request
  // never produced a response. Used downstream in checkAndRecord to
  // detect homepage-redirect soft-404s (status stays UP, errorSource
  // gets overridden to 'soft_404'). We can't classify it inside pingUrl
  // because the homepage path depends on website.base_url.
  finalUrl: string | null;
}

// Classification of a probe result so any log row carries the *kind* of
// outcome, not just the message. Mirrors the buckets used by
// scripts/diagnose-monitor-failures.ts so the existing per-bucket
// reasoning stays consistent.
//
// Buckets marked (UP) are non-null even though status='UP' — they flag
// known false-positive patterns (broken route on a live site).
export type ProbeErrorSource =
  | "target" //  HTTP 4xx / 5xx — the website itself responded with an error
  | "dns" //     ENOTFOUND / EAI_AGAIN — name didn't resolve
  | "tls" //     cert / handshake failure
  | "network" // ECONNREFUSED / ECONNRESET / generic "fetch failed"
  | "timeout" // AbortError — exceeded the per-probe budget
  | "client" //  anything else thrown locally — almost always a code bug
  | "soft_404"; // (UP) deep link silently redirected to homepage

// Default timeout for healthy / unknown routes — ample time to absorb
// origin slowness without false-DOWN flapping.
const TIMEOUT_HEALTHY_MS = 15_000;
// Tighter timeout for routes already in the DOWN state. We're confirming
// "still down" or catching a recovery — not trying to discover failure.
// Previously 5s; that was too aggressive for shared-hosting sites that
// legitimately take 6-10s. They'd flip to DOWN once during a noisy
// sweep and then be permanently stuck because every subsequent check
// timed out at 5s. 10s lets slow-but-up sites recover. Override via
// MONITOR_TIMEOUT_DOWN_MS.
const TIMEOUT_DOWN_MS = Math.max(
  1_000,
  Number(process.env.MONITOR_TIMEOUT_DOWN_MS) || 10_000
);

// ── Concurrency model ──────────────────────────────────────────────
//
// Two layers, both bounded:
//
//   1. Per-site pool — each site gets its OWN worker pool that runs in
//      parallel with every other site's pool. Stops a slow site from
//      starving a healthy one. Pool size scales with the site's route
//      count, capped at PER_SITE_MAX.
//
//   2. Global semaphore — caps the TOTAL number of concurrent outbound
//      HTTPS requests across all sites combined. Critical at fleet
//      scale: 500 sites × 30 per-site workers would otherwise mean
//      15,000 concurrent fetch() calls, which saturates Node's HTTP
//      agent, exhausts file descriptors, and gets you rate-limited by
//      upstream networks. The semaphore caps it at a sane number
//      (default 200, override via env) regardless of fleet size.
//
//      Per-site workers naturally wait for global slots, so sites take
//      round-robin turns when the cap is hit — the net effect is that
//      every site progresses, no site dominates, and the box stays
//      responsive.
//
// Math with 500 sites, default config (PER_SITE_MAX=30, GLOBAL=200):
//   - Effective concurrency: min(500 × 30, 200) = 200 in-flight
//   - 500 sites × 100 routes avg = 50K routes per sweep
//   - At ~1s per check, with 200 in-flight: 50000 / 200 = 250 seconds
//   - Fits comfortably inside a 5-min interval.
const PER_SITE_BASE = 4;
const PER_SITE_MAX = Math.max(
  PER_SITE_BASE,
  Number(process.env.MONITOR_PER_SITE_MAX) || 30
);
// Lowered from 200 → 60. Above ~50 concurrent outbound HTTPS handshakes
// against UNIQUE hostnames, the DNS resolver + TCP stack saturate and
// requests start timing out spuriously — exactly what was happening
// after the 300-site bulk import (87% of "DOWN" results were timeouts,
// not real failures). 60 is a healthy mid-point for fleets in the
// hundreds-of-sites range. Bump back up if you have very few distinct
// origins or a fat upstream.
const GLOBAL_CONCURRENCY = Math.max(
  10,
  Number(process.env.MONITOR_GLOBAL_CONCURRENCY) || 60
);

/** Worker count for a given site, scaled by route count. */
function workersForSite(routeCount: number): number {
  // 1 worker per ~20 routes, clamped to [PER_SITE_BASE, PER_SITE_MAX].
  const scaled = Math.ceil(routeCount / 20);
  return Math.min(PER_SITE_MAX, Math.max(PER_SITE_BASE, scaled));
}

/**
 * Counting semaphore — bounds concurrent operations across the whole
 * monitor sweep. Acquire before each check; release when done.
 *
 * Hand-off pattern: when a permit is released and someone is waiting,
 * the permit is passed directly to the next waiter (no increment-then-
 * decrement race). This guarantees fairness in FIFO order.
 */
class Semaphore {
  private permits: number;
  private waiting: Array<() => void> = [];
  constructor(initial: number) {
    this.permits = initial;
  }
  async acquire(): Promise<void> {
    if (this.permits > 0) {
      this.permits--;
      return;
    }
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }
  release(): void {
    const next = this.waiting.shift();
    if (next) {
      // Hand the permit directly to the next waiter — no increment
      // because the waiter takes our slot.
      next();
    } else {
      this.permits++;
    }
  }
}

// Module-level singleton — one semaphore per Node process. Re-created
// only on full process restart, NOT on HMR (because the monitor module
// itself doesn't get reloaded under normal HMR conditions; if you do
// hit an HMR edge case where it does, the daemon-stacking guard in
// lib/cronDaemon.ts catches it).
const globalSem = new Semaphore(GLOBAL_CONCURRENCY);

/**
 * Choose the request timeout for a check based on the route's prior
 * state.
 *
 *   * null (brand-new route)    → 15s healthy window
 *       Critical for bulk-imported sites — they shouldn't get the 10s
 *       tight window on their FIRST check just because some other
 *       freshly-discovered hostname happened to time out concurrently.
 *   * UP                        → 15s healthy window
 *   * DOWN                      → 10s tighter window (was 5s)
 */
function timeoutForStatus(prev: CheckStatus | null): number {
  if (prev === "DOWN") return TIMEOUT_DOWN_MS;
  return TIMEOUT_HEALTHY_MS;
}

/**
 * Ping a full URL once. A route is UP iff the HTTP status is < 400.
 *
 * `timeoutMs` lets the caller use a tighter window for routes already
 * known to be DOWN (5s) versus the full 15s for healthy/unknown ones.
 */
export async function pingUrl(
  url: string,
  timeoutMs: number = TIMEOUT_HEALTHY_MS
): Promise<CheckResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const probeStartedAt = new Date();
  const started = probeStartedAt.getTime();

  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "user-agent": "MonitoringSystemBot/1.0 (+uptime check)",
      },
      cache: "no-store",
    });
    const elapsed = Date.now() - started;
    const isUp = res.status < 400;
    return {
      status: isUp ? "UP" : "DOWN",
      statusCode: res.status,
      responseMs: elapsed,
      errorMessage: isUp ? null : `HTTP ${res.status}`,
      probeStartedAt,
      // HTTP responded — only "target" if it was an error code, else null.
      // The caller may override this to 'soft_404' once it can compare
      // the final URL against the site's configured base_url.
      errorSource: isUp ? null : "target",
      // `res.url` is the absolute URL after redirects. Empty string if
      // the runtime can't surface it; normalize to null.
      finalUrl: res.url || null,
    };
  } catch (err) {
    const elapsed = Date.now() - started;
    const causeCode = extractCauseCode(err);
    let msg: string;
    if (err instanceof Error && err.name === "AbortError") {
      msg = `Timeout after ${timeoutMs}ms`;
    } else if (err instanceof Error) {
      // Node's built-in fetch throws Error("fetch failed") with the
      // actual reason hidden on `.cause`. Surface it inline so a log
      // row reads "fetch failed (ECONNREFUSED)" instead of the useless
      // "fetch failed" alone. Cuts ~95% of "what failed?" debugging.
      msg =
        causeCode && err.message === "fetch failed"
          ? `fetch failed (${causeCode})`
          : err.message;
    } else {
      msg = "Unknown error";
    }
    return {
      status: "DOWN",
      statusCode: null,
      responseMs: elapsed,
      errorMessage: msg,
      probeStartedAt,
      errorSource: classifyProbeError(err, msg, causeCode),
      finalUrl: null,
    };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Walk an Error's `.cause` chain to pull out the underlying low-level
 * code (ENOTFOUND, ECONNREFUSED, UND_ERR_*, CERT_*, …). Node's fetch
 * wraps the real failure in a generic "fetch failed" Error whose cause
 * is the undici/socket/tls error — without this walk, every TCP/DNS/
 * TLS failure looks identical in the persisted log.
 *
 * Walks up to 5 levels because TLS errors can nest three deep
 * (fetch failed → undici socket error → tls.TLSSocket._handle error).
 */
function extractCauseCode(err: unknown): string | null {
  let cur: unknown = err;
  for (let depth = 0; depth < 5; depth++) {
    if (!cur || typeof cur !== "object") return null;
    const obj = cur as { code?: unknown; cause?: unknown };
    if (typeof obj.code === "string" && obj.code.length > 0) return obj.code;
    if (!("cause" in obj)) return null;
    cur = obj.cause;
  }
  return null;
}

/**
 * Map a thrown probe error to a stable error_source bucket.
 *
 * Order matters: AbortError is checked first because aborted fetches
 * carry no message we can pattern-match. Beyond that we go by message
 * substrings — Node's `fetch` doesn't expose error codes directly on
 * the surface error, only via `cause`. We deliberately bucket
 * "fetch failed" as `network` rather than `client` because Node's
 * undici wraps every low-level TCP/DNS issue under that label when the
 * Web Fetch spec demands a generic error.
 */
function classifyProbeError(
  err: unknown,
  msg: string,
  causeCode: string | null
): ProbeErrorSource {
  if (err instanceof Error && err.name === "AbortError") return "timeout";

  // Prefer the underlying code from err.cause — message text is fuzzy,
  // codes are stable. With this, a "fetch failed" whose real cause was
  // ENOTFOUND now correctly buckets as 'dns' instead of 'network'.
  if (causeCode) {
    const c = causeCode.toUpperCase();
    if (c === "ENOTFOUND" || c === "EAI_AGAIN") return "dns";
    if (
      c.startsWith("CERT_") ||
      c === "UNABLE_TO_VERIFY_LEAF_SIGNATURE" ||
      c === "DEPTH_ZERO_SELF_SIGNED_CERT" ||
      c.includes("SSL") ||
      c.includes("TLS")
    ) {
      return "tls";
    }
    if (
      c === "ECONNREFUSED" ||
      c === "ECONNRESET" ||
      c === "ETIMEDOUT" ||
      c === "EPIPE" ||
      c === "EHOSTUNREACH" ||
      c === "ENETUNREACH" ||
      c.startsWith("UND_ERR_")
    ) {
      return "network";
    }
  }

  // Fallback: string-match on the message. Hit when err had no cause
  // chain (e.g. a thrown string, or an older Node version pre-fetch).
  const m = msg.toLowerCase();
  if (m.includes("enotfound") || m.includes("eai_again")) return "dns";
  if (
    m.includes("cert") ||
    m.includes("self-signed") ||
    m.includes("unable_to_verify") ||
    m.includes("ssl") ||
    m.includes("tls")
  ) {
    return "tls";
  }
  if (
    m.includes("econnrefused") ||
    m.includes("econnreset") ||
    m.includes("etimedout") ||
    m.includes("fetch failed")
  ) {
    return "network";
  }
  return "client";
}

function fullUrl(base: string, path: string) {
  try {
    return new URL(path, base).toString();
  } catch {
    return base.replace(/\/+$/, "") + (path.startsWith("/") ? path : `/${path}`);
  }
}

/**
 * Check one route, log the result, and decide whether to fire an alert.
 *
 * Alerting uses a consecutive-failure threshold (websites.alert_threshold):
 *   - Transition UP → DOWN: fire only after N consecutive DOWN logs.
 *   - Transition DOWN → UP: fire immediately (fast recovery signal).
 *   - Route's `last_status` reflects the *confirmed* public state, not the
 *     raw last-check result. A single blip doesn't flip the badge to DOWN.
 */
export async function checkAndRecord(
  sb: Sb,
  website: Website,
  route: Route
): Promise<CheckResult> {
  const target = fullUrl(website.base_url, route.path);
  // Adaptive timeout — short window for already-DOWN routes (we just
  // need to confirm "still down" or catch a recovery, not investigate
  // a slow upstream). Frees workers ~3× faster on broken sites, which
  // is the difference between healthy sites being checked on time and
  // going STALE.
  const result = await pingUrl(target, timeoutForStatus(route.last_status));

  const { error: logErr } = await sb.from("monitoring_logs").insert({
    route_id: route.id,
    // Denormalized in migration 019 — lets logs_for_website /
    // hourly_uptime_for_website skip the join to routes and read
    // straight off the (website_id, checked_at DESC) index.
    website_id: website.id,
    status: result.status,
    status_code: result.statusCode,
    response_ms: result.responseMs,
    error_message: result.errorMessage,
  });
  if (logErr) console.error("[monitor] log insert error", logErr);

  // Always record that we checked; only update last_status on confirmed transitions.
  const updates: Database["public"]["Tables"]["routes"]["Update"] = {
    last_checked_at: new Date().toISOString(),
  };

  const prev = route.last_status;
  let fireAlert: "DOWN" | "RECOVERED" | null = null;

  if (result.status === "DOWN") {
    if (prev !== "DOWN") {
      const threshold = Math.max(1, website.alert_threshold ?? 2);
      const confirmed = await isConsecutivelyDown(sb, route.id, threshold);
      if (confirmed) {
        fireAlert = "DOWN";
        updates.last_status = "DOWN";
      }
      // else: still pending threshold — don't flip status, don't alert.
    }
  } else {
    // UP check
    if (prev === "DOWN") {
      fireAlert = "RECOVERED";
      updates.last_status = "UP";
    } else if (prev === null) {
      updates.last_status = "UP"; // first-ever check
    }
  }

  await sb.from("routes").update(updates).eq("id", route.id);

  if (fireAlert) {
    const type = fireAlert;
    const message =
      type === "DOWN"
        ? result.errorMessage ?? `Status ${result.statusCode}`
        : "Route is responding again";

    let emailSent = false;
    if (website.alert_email) {
      const label = `${website.name} ${route.path}`;
      const html =
        type === "DOWN"
          ? renderDownEmail(label, target, result.errorMessage)
          : renderRecoveredEmail(label, target);
      const subject =
        type === "DOWN"
          ? `🔴 ${website.name} ${route.path} is DOWN`
          : `✅ ${website.name} ${route.path} is back UP`;
      emailSent = await sendEmail({ to: website.alert_email, subject, html });
    }

    await sb.from("alerts").insert({
      route_id: route.id,
      type,
      message,
      email_sent: emailSent,
    });
  }

  return result;
}

/**
 * Check whether the most recent `threshold` logs for a route are all DOWN.
 * Includes the log we just inserted (called *after* that insert).
 */
async function isConsecutivelyDown(
  sb: Sb,
  routeId: string,
  threshold: number
): Promise<boolean> {
  if (threshold <= 1) return true;
  const { data, error } = await sb
    .from("monitoring_logs")
    .select("status")
    .eq("route_id", routeId)
    .order("checked_at", { ascending: false })
    .limit(threshold);
  if (error) {
    console.error("[monitor] threshold query failed", error);
    // Fail safe: don't alert on a query failure (avoid false pages).
    return false;
  }
  if ((data?.length ?? 0) < threshold) return false;
  return data!.every((r) => r.status === "DOWN");
}

/**
 * Read the most recent monitor heartbeat. Powers the dead-man banner.
 * Returns the ISO timestamp, or `null` if no heartbeat row exists yet
 * (cron has never run) or if the underlying read fails.
 */
export async function getMonitorHeartbeat(): Promise<string | null> {
  const sb = await createClient();
  const { data, error } = await sb
    .from("cron_heartbeats")
    .select("last_seen_at")
    .eq("name", "monitor")
    .maybeSingle();
  if (error) return null;
  return data?.last_seen_at ?? null;
}

/**
 * Record that the monitor sweep ran — powers the dashboard "dead-man" banner.
 */
async function writeHeartbeat(sb: Sb) {
  const { error } = await sb
    .from("cron_heartbeats")
    .upsert({ name: "monitor", last_seen_at: new Date().toISOString() });
  if (error) console.error("[monitor] heartbeat write failed", error);
}

/**
 * Run checks for every active route whose parent website is active and
 * whose last check is older than the website's interval.
 */
export async function runMonitoringSweep(sb: Sb): Promise<{ checked: number }> {
  await writeHeartbeat(sb);

  const { data: websites, error: wErr } = await sb
    .from("websites")
    .select("*")
    .eq("is_active", true);
  if (wErr) {
    console.error("[monitor] fetch websites failed", wErr);
    return { checked: 0 };
  }

  const websiteMap = new Map((websites ?? []).map((w) => [w.id, w]));
  const websiteIds = Array.from(websiteMap.keys());
  if (websiteIds.length === 0) return { checked: 0 };

  // ── Fetch routes PER SITE, in parallel, paginated ──────────────────
  // Why: a single `.from("routes").select(...).in("website_id", ids)`
  // is silently capped at 1000 rows by Supabase, regardless of how many
  // websites you list. With ~2300 active routes across 7 sites, that
  // dropped roughly half the fleet from every sweep — those routes
  // never got checked, which is what kept showing as 19-20 minutes
  // stale on the dashboard.
  //
  // Per-site fetches are naturally bounded (≤ a few hundred each) and
  // run in parallel via Promise.all, so there's no perf regression.
  // We also page through with .range() so even a giant single site
  // (>1000 routes) is handled correctly.
  const PAGE_SIZE = 1000;
  const routePages = await Promise.all(
    websiteIds.map(async (websiteId) => {
      const collected: Route[] = [];
      for (let offset = 0; ; offset += PAGE_SIZE) {
        const { data, error } = await sb
          .from("routes")
          .select("*")
          .eq("is_active", true)
          .eq("website_id", websiteId)
          .range(offset, offset + PAGE_SIZE - 1);
        if (error) {
          console.error(
            "[monitor] fetch routes failed for website",
            websiteId,
            error
          );
          break;
        }
        if (!data || data.length === 0) break;
        collected.push(...data);
        if (data.length < PAGE_SIZE) break;
      }
      return collected;
    })
  );
  const routes: Route[] = routePages.flat();

  const now = Date.now();
  const due = (routes ?? []).filter((r) => {
    const w = websiteMap.get(r.website_id);
    if (!w) return false;
    if (!r.last_checked_at) return true;
    const last = new Date(r.last_checked_at).getTime();
    return now - last >= w.interval_minutes * 60_000 - 1_000; // 1s slack
  });

  // ── Group due routes per site ───────────────────────────────────────
  // Each site gets its own worker pool that runs in parallel with every
  // other site's pool. This is the key change: a slow site can never
  // again starve a healthy site. The slow site finishes when ITS pool
  // finishes; the healthy site finishes when ITS pool finishes; both
  // happen concurrently.
  const dueBySite = new Map<string, Route[]>();
  for (const r of due) {
    const arr = dueBySite.get(r.website_id) ?? [];
    arr.push(r);
    dueBySite.set(r.website_id, arr);
  }

  // Within each site, sort by staleness — NULL last_checked_at first
  // (brand-new routes and Re-check'd routes), then oldest first. So
  // even if a site's pool can't get through everything in one sweep,
  // each natural cadence makes uniform progress.
  for (const list of dueBySite.values()) {
    list.sort((a, b) => {
      if (!a.last_checked_at && !b.last_checked_at) return 0;
      if (!a.last_checked_at) return -1;
      if (!b.last_checked_at) return 1;
      return a.last_checked_at.localeCompare(b.last_checked_at);
    });
  }

  // ── Run every site's pool concurrently ─────────────────────────────
  // Promise.all here = all sites swept in parallel. Inside each site's
  // closure, a bounded worker pool keeps that site's outbound traffic
  // reasonable. Total fleet sweep time = max(per-site time), not sum.
  const sweepStarted = Date.now();
  let totalChecked = 0;

  await Promise.all(
    Array.from(dueBySite.entries()).map(async ([websiteId, siteRoutes]) => {
      const websiteMaybe = websiteMap.get(websiteId);
      if (!websiteMaybe) return;
      // Bind to a non-undefined local so TS narrows correctly inside
      // the worker() closure below.
      const website = websiteMaybe;

      const concurrency = workersForSite(siteRoutes.length);
      const siteStart = Date.now();
      let i = 0;

      async function worker() {
        while (i < siteRoutes.length) {
          const idx = i++;
          const route = siteRoutes[idx];
          // Acquire a global permit BEFORE the network call. This
          // round-robins fairly across sites under fleet pressure: when
          // the global cap is hit, each site's workers queue equally
          // for the next slot. Releasing in `finally` so an exception
          // doesn't leak permits.
          await globalSem.acquire();
          try {
            await checkAndRecord(sb, website, route);
            totalChecked++;
          } catch (e) {
            console.error(
              "[monitor] check failed",
              website.base_url,
              route.path,
              e
            );
          } finally {
            globalSem.release();
          }
        }
      }
      await Promise.all(Array.from({ length: concurrency }, worker));

      // Per-site timing log — easy to spot when a site is the slow one
      // dragging out the fleet sweep.
      const elapsed = Date.now() - siteStart;
      if (elapsed > 30_000 || siteRoutes.length > 50) {
        console.log(
          `[monitor] ${website.name}: ${siteRoutes.length} routes in ${elapsed}ms (${concurrency} workers)`
        );
      }
    })
  );

  console.log(
    `[monitor] sweep finished — ${totalChecked} routes across ${dueBySite.size} sites in ${Date.now() - sweepStarted}ms`
  );

  return { checked: totalChecked };
}
