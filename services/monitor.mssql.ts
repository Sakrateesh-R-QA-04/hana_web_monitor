/**
 * MSSQL implementation of the monitor service — the daemon's heaviest
 * writer.
 *
 * Architecture decisions worth knowing:
 *   * Pure helpers (pingUrl, Semaphore, timeout constants) are imported
 *     from the Supabase impl to avoid duplication. They have zero
 *     backend coupling — pure JS.
 *   * The Supabase client (`Sb`) parameter is preserved on the public
 *     functions so `lib/cronDaemon.ts` doesn't need to change. The
 *     MSSQL impl ignores it; data access goes through the Kysely `db`.
 *   * Date columns: thanks to db/plugin-date-to-iso.ts, every result
 *     row already has timestamps as ISO strings. No manual conversion
 *     needed in this file.
 *
 * What this file does on every monitor sweep (called once a minute):
 *   1. Heartbeat into cron_heartbeats (for the dashboard's "is the
 *      daemon alive?" indicator).
 *   2. Fetch all active websites + their active routes (per-site
 *      paginated to handle giant sites).
 *   3. Group due routes by site, run per-site worker pools in parallel
 *      bounded by a global semaphore.
 *   4. For each route: HTTP ping, INSERT into monitoring_logs, UPDATE
 *      routes.last_status if the public state changed, INSERT into
 *      alerts on UP↔DOWN transitions, fire email on transitions.
 *
 * Concurrency model unchanged from the Supabase impl — see comments
 * in monitor.supabase.ts for the math.
 */
import { sql } from "kysely";
import type { Selectable } from "kysely";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database as SbDatabase } from "@/types/database";
import { db } from "@/db";
import type { RoutesTable, WebsitesTable } from "@/db/schema";
import { sendEmail, renderDownEmail, renderRecoveredEmail } from "@/lib/email";

// Pure-helper re-exports from the Supabase impl. Sharing them keeps the
// fetch logic, semaphore, and tuning constants single-sourced — change
// them once, both backends benefit.
export {
  pingUrl,
  type CheckResult,
} from "./monitor.supabase";
import {
  pingUrl,
  type CheckResult,
} from "./monitor.supabase";

// Re-create the same module-level constants here so this file is
// self-contained for callers reading just one side of the barrel.
const TIMEOUT_HEALTHY_MS = 15_000;
// Tightened-timeout window for routes already in DOWN state.
// Previously 5s — that was too aggressive for shared-hosting sites that
// legitimately take 6-10s to respond. They flipped to DOWN once during
// a noisy bulk-import sweep, and the 5s window kept timing out every
// subsequent check → they were stuck in DOWN forever. 10s is still
// faster than the healthy 15s but lets genuinely-slow-but-up sites
// recover. Overridable via MONITOR_TIMEOUT_DOWN_MS.
const TIMEOUT_DOWN_MS = Math.max(
  1_000,
  Number(process.env.MONITOR_TIMEOUT_DOWN_MS) || 10_000
);

const PER_SITE_BASE = 4;
const PER_SITE_MAX = Math.max(
  PER_SITE_BASE,
  Number(process.env.MONITOR_PER_SITE_MAX) || 30
);
// Lowered from 200 → 60. Above ~50 concurrent outbound HTTPS handshakes
// against UNIQUE hostnames, the DNS resolver + TCP stack saturate and
// requests start timing out spuriously. 60 is a healthy mid-point for
// fleets in the hundreds-of-sites range. Bump back up if you have very
// few distinct origins or a fat upstream. Overridable.
const GLOBAL_CONCURRENCY = Math.max(
  10,
  Number(process.env.MONITOR_GLOBAL_CONCURRENCY) || 60
);
// Hard cap on routes processed per single sweep. With the fleet at
// 100k+ routes a cap of 1000 means a full cycle takes ~100 sweeps ×
// 60s = ~100 min. Bumped to 3000 (still safe for the 60s tick at the
// new lower concurrency).
const MONITOR_MAX_PER_SWEEP = Math.max(
  100,
  Number(process.env.MONITOR_MAX_PER_SWEEP) || 3000
);

function workersForSite(routeCount: number): number {
  const scaled = Math.ceil(routeCount / 20);
  return Math.min(PER_SITE_MAX, Math.max(PER_SITE_BASE, scaled));
}

/**
 * Choose the request timeout for a check based on the route's prior
 * state.
 *
 *   * null (brand-new route)    → 15s healthy window
 *       NEW: this is the critical fix for bulk-imported sites.
 *       Previously a bulk-import sweep could time out new sites in
 *       parallel under network pressure and they'd flip toward DOWN
 *       on the very first check.
 *   * UP                        → 15s healthy window
 *   * DOWN                      → 10s tighter window (was 5s)
 */
function timeoutForStatus(prev: "UP" | "DOWN" | null): number {
  if (prev === "DOWN") return TIMEOUT_DOWN_MS;
  return TIMEOUT_HEALTHY_MS;
}

/**
 * Counting semaphore — duplicated here as a separate instance from the
 * Supabase impl's. Both backends never run at the same time (`USE_MSSQL`
 * is read once at startup, see lib/backend.ts), so two singletons just
 * mean ~200 bytes of memory for the unused one.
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
      next();
    } else {
      this.permits++;
    }
  }
}

const globalSem = new Semaphore(GLOBAL_CONCURRENCY);

function fullUrl(base: string, path: string): string {
  try {
    return new URL(path, base).toString();
  } catch {
    return base.replace(/\/+$/, "") + (path.startsWith("/") ? path : `/${path}`);
  }
}

/**
 * Detect a "soft-404": the requested deep link silently redirected to
 * the site's homepage and returned 200. The site is alive (so status
 * stays UP, no alert fires) but the route is effectively broken — we
 * still want to surface that in dashboards / the timing report.
 *
 * Definition of "homepage" here is deliberately strict to avoid
 * false-flagging legitimate redirects:
 *   - Final URL's host must match base_url's host.
 *   - Final URL's path (trailing slash stripped) must equal base_url's
 *     path (usually "/"). This handles subdirectory installs where
 *     base_url is e.g. "https://example.com/store".
 *   - The originally-requested path must be strictly deeper than the
 *     homepage path — `/` requesting `/` is not a soft-404.
 *
 * Returns false on any URL parse error so a malformed input never
 * causes a misclassification.
 */
function isHomepageRedirect(
  target: string,
  finalUrl: string | null,
  baseUrl: string
): boolean {
  if (!finalUrl) return false;
  try {
    const t = new URL(target);
    const f = new URL(finalUrl);
    const b = new URL(baseUrl);
    const stripSlash = (p: string) => p.replace(/\/+$/, "") || "/";
    const tPath = stripSlash(t.pathname);
    const fPath = stripSlash(f.pathname);
    const bPath = stripSlash(b.pathname);
    return f.host === b.host && fPath === bPath && tPath !== fPath;
  } catch {
    return false;
  }
}

// ── Domain types — shared shape with monitor.supabase.ts ─────────────
type Website = Selectable<WebsitesTable>;
type Route = Selectable<RoutesTable>;

// `Sb` parameter is kept on the public exports for signature compat
// with `lib/cronDaemon.ts`. The MSSQL impl ignores it (data goes
// through Kysely's `db`). Marked `unknown` so callers don't have to
// supply a real client when invoking from MSSQL-only contexts.
type Sb = SupabaseClient<SbDatabase>;

/**
 * One entry in the per-sweep collector for the "immediate HTTP error"
 * Slack notification. Populated inside checkAndRecord whenever a route
 * returns an HTTP 4xx/5xx response (regardless of transition state).
 * The sweep flushes the collector once after all worker pools finish,
 * grouped by site, into a single Slack message.
 *
 * Per-route dedupe lives at flush time via `lastImmediateNotifyByRoute`
 * — same route is silenced for IMMEDIATE_COOLDOWN_MS after a successful
 * Slack send so a chronically-broken route doesn't blast the channel
 * every minute.
 */
export interface ImmediateDownEntry {
  routeId: string;
  websiteId: string;
  websiteName: string;
  websiteUrl: string;
  routePath: string;
  fullUrl: string;
  statusCode: number;
  errorMessage: string | null;
}

/**
 * Per-route notification timestamps for the immediate-down Slack hook.
 * Lives in-memory (lost on restart, which is fine — a fresh process is
 * allowed to re-notify everything once, and the channel naturally
 * tolerates that).
 */
const lastImmediateNotifyByRoute = new Map<string, number>();
const IMMEDIATE_COOLDOWN_MS = Math.max(
  60_000,
  Number(process.env.MONITOR_IMMEDIATE_COOLDOWN_MS) || 60 * 60 * 1000
);

/**
 * Check one route, log the result, decide whether to fire an alert.
 *
 * @param immediateDownCollector - optional side-channel array. When
 *   provided AND this probe completes the transition criteria
 *   (statusCode is 4xx/5xx AND fireAlert==='DOWN'), pushes one entry.
 *   The sweep emits a single grouped Slack message from the collected
 *   entries after all workers finish.
 */
export async function checkAndRecord(
  _sb: Sb,
  website: Website,
  route: Route,
  immediateDownCollector?: ImmediateDownEntry[]
): Promise<CheckResult> {
  const target = fullUrl(website.base_url, route.path);
  const result = await pingUrl(target, timeoutForStatus(route.last_status));

  // Soft-404 override: a UP result that landed on the site's homepage
  // means the deep link is broken even though the site itself is alive.
  // Keep status='UP' so no alert fires and the site's uptime stays
  // accurate, but tag the row with errorSource='soft_404' so dashboards
  // and the timing report can surface broken routes distinctly.
  //
  // Concrete example from the field:
  //   https://www.williampauldesigndenver.com/categories/st.-patrick-s-day/384518
  //   → 302 → https://www.williampauldesigndenver.com/  (200 OK)
  // Today this records as a clean UP row; with the override it records
  // UP + error_source='soft_404'.
  let effectiveErrorSource = result.errorSource;
  if (
    result.status === "UP" &&
    isHomepageRedirect(target, result.finalUrl, website.base_url)
  ) {
    effectiveErrorSource = "soft_404";
  }

  // Insert the log row. `website_id` is the denormalized column from
  // migration 019 — every per-site read query relies on it.
  //
  // Migration 009 adds two diagnostic fields:
  //   probe_started_at — Node clock at fetch start (from pingUrl). With
  //                      checked_at (DB DEFAULT at commit) it lets the
  //                      timing report derive DB-side write lag.
  //   error_source     — classified bucket. NULL on clean UP; non-null
  //                      on DOWN rows AND on UP+soft_404 rows.
  try {
    await db
      .insertInto("hwm_monitoring_logs")
      .values({
        route_id: route.id,
        website_id: website.id,
        status: result.status,
        status_code: result.statusCode,
        response_ms: result.responseMs,
        error_message: result.errorMessage,
        probe_started_at: result.probeStartedAt,
        error_source: effectiveErrorSource,
      })
      .execute();
  } catch (e) {
    console.error("[monitor] log insert error", e);
  }

  // Decide whether to flip routes.last_status and/or fire an alert.
  // Same logic as the Supabase version.
  const prev = route.last_status;
  let fireAlert: "DOWN" | "RECOVERED" | null = null;

  // Build the SET clause incrementally so we always touch
  // last_checked_at but only touch last_status on confirmed transitions.
  const updates: { last_checked_at: Date; last_status?: "UP" | "DOWN" } = {
    last_checked_at: new Date(),
  };

  if (result.status === "DOWN") {
    if (prev !== "DOWN") {
      const threshold = Math.max(1, website.alert_threshold ?? 2);
      const confirmed = await isConsecutivelyDown(route.id, threshold);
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

  await db
    .updateTable("hwm_routes")
    .set(updates)
    .where("id", "=", route.id)
    .execute();

  // Immediate-error Slack collector — push a row on EVERY 4xx/5xx
  // probe (no transition gate). Dedupe by route at flush time so a
  // chronically-broken route doesn't re-notify every sweep; the
  // per-route cooldown (default 60 min) lives in
  // lastImmediateNotifyByRoute and is checked just before send.
  //
  // Why we left the transition gate behind: the user explicitly asked
  // for "immediate" notification on 400/500 responses. The previous
  // version only fired on UP → DOWN transitions, which meant
  // chronically-broken routes (most of the current DOWN inventory)
  // never produced a Slack alert. Now every 4xx/5xx is a candidate;
  // the cooldown is what bounds noise.
  if (
    immediateDownCollector !== undefined &&
    result.statusCode != null &&
    result.statusCode >= 400 &&
    result.statusCode <= 599
  ) {
    immediateDownCollector.push({
      routeId: route.id,
      websiteId: website.id,
      websiteName: website.name,
      websiteUrl: website.base_url,
      routePath: route.path,
      fullUrl: target,
      statusCode: result.statusCode,
      errorMessage: result.errorMessage,
    });
  }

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

    await db
      .insertInto("hwm_alerts")
      .values({
        route_id: route.id,
        type,
        message,
        email_sent: emailSent,
      })
      .execute();
  }

  return result;
}

/**
 * Whether the most recent `threshold` log rows for a route are all
 * status='DOWN'. Same fail-safe: on query failure return `false` so
 * we don't false-page on a transient DB hiccup.
 */
async function isConsecutivelyDown(
  routeId: string,
  threshold: number
): Promise<boolean> {
  if (threshold <= 1) return true;
  try {
    const rows = await db
      .selectFrom("hwm_monitoring_logs")
      .select("status")
      .where("route_id", "=", routeId)
      .orderBy("checked_at", "desc")
      .offset(0)
      .fetch(threshold)
      .execute();
    if (rows.length < threshold) return false;
    return rows.every((r) => r.status === "DOWN");
  } catch (e) {
    console.error("[monitor] threshold query failed", e);
    return false;
  }
}

/**
 * Read the most recent monitor heartbeat. Powers the dead-man banner.
 * Returns ISO timestamp string, or `null` if missing / on read failure.
 */
export async function getMonitorHeartbeat(): Promise<string | null> {
  try {
    const row = await db
      .selectFrom("hwm_cron_heartbeats")
      .select(["last_seen_at"])
      .where("name", "=", "monitor")
      .executeTakeFirst();
    return row?.last_seen_at ?? null;
  } catch {
    return null;
  }
}

/**
 * Heartbeat for the dashboard "is the daemon alive?" check. UPSERT
 * pattern in MSSQL = MERGE; we use a parameterised one so it works
 * for first-ever insert as well as repeat updates.
 */
async function writeHeartbeat(): Promise<void> {
  try {
    await sql`
      MERGE dbo.hwm_cron_heartbeats AS t
      USING (SELECT 'monitor' AS name, SYSUTCDATETIME() AS last_seen_at) AS s
        ON t.name = s.name
      WHEN MATCHED THEN UPDATE SET last_seen_at = s.last_seen_at
      WHEN NOT MATCHED THEN INSERT (name, last_seen_at) VALUES (s.name, s.last_seen_at);
    `.execute(db);
  } catch (e) {
    console.error("[monitor] heartbeat write failed", e);
  }
}

/**
 * Run checks for every active route whose parent website is active and
 * whose last check is older than the website's interval.
 */
export async function runMonitoringSweep(
  _sb: Sb
): Promise<{ checked: number }> {
  await writeHeartbeat();

  // Fetch active websites first.
  let websites: Website[];
  try {
    websites = await db
      .selectFrom("hwm_websites")
      .selectAll()
      .where("is_active", "=", true)
      .execute();
  } catch (e) {
    console.error("[monitor] fetch websites failed", e);
    return { checked: 0 };
  }

  const websiteMap = new Map(websites.map((w) => [w.id, w]));
  const websiteIds = Array.from(websiteMap.keys());
  if (websiteIds.length === 0) return { checked: 0 };

  // ── Per-site redirect detection (migration 013 cadence) ────────────
  //
  // Why this is fire-and-forget + capped:
  //   The previous version awaited a Promise.all over every due site
  //   AND ran each detection without bounded concurrency. On the first
  //   sweep after a daemon restart, ALL websites had
  //   last_redirect_check_at = NULL → every site was due → the sweep
  //   blocked for tens of seconds on 365+ outbound HTTPS probes (each
  //   with a 10s timeout) before route probes could begin. Routes
  //   drifted to "Stale" within minutes.
  //
  // The fix:
  //   1. Cap to MONITOR_REDIRECT_DETECTION_CAP per sweep. NULL sites
  //      (never checked) are prioritised so a fresh fleet primes in
  //      ~N/cap sweeps without thundering-herd.
  //   2. Each task acquires the global semaphore (shared with route
  //      probes) — they compete fairly on the same 60-slot budget
  //      instead of forming a separate pool that crowds the OS/network.
  //   3. Fire-and-forget at the sweep level. Detection runs in parallel
  //      with the route worker pools; an `applied` outcome triggers
  //      syncSitemap inside its own task without holding up the sweep.
  //
  // Failure mode: an `applied` site's NEW routes won't be probed until
  // the next sweep tick (when the async syncSitemap that just landed
  // has reconciled the routes table). One-sweep delay is acceptable.
  const REDIRECT_DETECTION_CAP = Math.max(
    5,
    Number(process.env.MONITOR_REDIRECT_DETECTION_CAP) || 25
  );
  const { isRedirectCheckDue, processSiteRedirect } = await import(
    "@/services/siteRedirect"
  );
  const dueForRedirect = websites
    .filter((w) =>
      isRedirectCheckDue(w.last_redirect_check_at, w.interval_minutes)
    )
    // NULL last_redirect_check_at first (never-checked, highest urgency),
    // then oldest check first. Same ordering pattern as the route-probe
    // staleness sort below.
    .sort((a, b) => {
      if (!a.last_redirect_check_at && !b.last_redirect_check_at) return 0;
      if (!a.last_redirect_check_at) return -1;
      if (!b.last_redirect_check_at) return 1;
      return a.last_redirect_check_at.localeCompare(b.last_redirect_check_at);
    })
    .slice(0, REDIRECT_DETECTION_CAP);

  if (dueForRedirect.length > 0) {
    console.log(
      `[monitor] dispatching ${dueForRedirect.length} redirect probe(s) (cap ${REDIRECT_DETECTION_CAP})`
    );
  }

  for (const w of dueForRedirect) {
    // Intentionally not awaited — these run in the background alongside
    // route probes. Each task uses the same globalSem so concurrency
    // is bounded globally; the sweep never waits for redirect detection.
    void (async () => {
      await globalSem.acquire();
      try {
        const outcome = await processSiteRedirect(
          w.id,
          w.base_url,
          w.interval_minutes
        );
        if (outcome.outcome === "applied") {
          // base_url was swapped transactionally inside processSiteRedirect.
          // Kick a sitemap sync against the new domain. We don't refresh
          // websiteMap from here because this task may resolve AFTER the
          // current sweep's route probes have already started (or finished).
          // Next sweep will pick up the new routes naturally.
          try {
            const { syncSitemap } = await import("@/services/routes");
            await syncSitemap(w.id);
          } catch (e) {
            console.error(
              "[monitor] post-redirect sitemap sync failed for",
              w.base_url,
              e
            );
          }
        }
      } catch (e) {
        console.error("[monitor] redirect detection failed for", w.base_url, e);
      } finally {
        globalSem.release();
      }
    })();
  }

  // Fetch routes per-site in parallel. MSSQL doesn't have the 1000-row
  // PostgREST cap, but we keep the per-site fetch pattern for parity
  // and because it's still the right way to handle huge sites.
  const routePages = await Promise.all(
    websiteIds.map(async (websiteId) => {
      try {
        return await db
          .selectFrom("hwm_routes")
          .selectAll()
          .where("is_active", "=", true)
          .where("website_id", "=", websiteId)
          .execute();
      } catch (e) {
        console.error(
          "[monitor] fetch routes failed for website",
          websiteId,
          e
        );
        return [] as Route[];
      }
    })
  );
  const routes: Route[] = routePages.flat();

  const now = Date.now();
  const dueAll = routes.filter((r) => {
    const w = websiteMap.get(r.website_id);
    if (!w) return false;
    if (!r.last_checked_at) return true;
    const last = new Date(r.last_checked_at).getTime();
    return now - last >= w.interval_minutes * 60_000 - 1_000; // 1s slack
  });

  // Two-pass per-site fair-share selection.
  //
  // Background — what we tried first and why it didn't work:
  //   v1: sort ALL due routes by staleness, take top N. A handful of
  //       huge sites with thousands of stale routes monopolised the
  //       budget. ~5-6 sites touched per sweep.
  //   v2: group by site, sort sites by stalest-route, take up to K
  //       per site in that order. Better — touched ~42 sites/sweep.
  //       But on a 319-site fleet, 276 sites still got zero attention
  //       per minute, drifting past their interval and showing Stale.
  //
  // What this version does (v3):
  //   Pass 1 — Guarantee MIN_PER_SITE probes for EVERY site with due
  //   routes. Touches the entire active fleet each sweep so the
  //   dashboard's per-site "Last checked" (which is MAX across the
  //   site's routes) stays fresh and Stale badges don't appear.
  //
  //   Pass 2 — With the remaining budget, drain the stalest sites
  //   further up to PER_SITE_PER_SWEEP each. The fattest sites that
  //   genuinely have many overdue routes get the bulk of the budget.
  //
  //   With budget=750, 318 due sites, MIN=1, CAP=25:
  //     pass 1: 318 probes → every site touched
  //     pass 2: 432 probes / 24 (CAP minus the 1 already taken)
  //              ≈ 17 stalest sites get a deep drain pass
  //
  // Root cause #1 (~27× capacity-vs-demand mismatch from the fleet
  // shape) is NOT fixable here — see scripts/diagnose-sweep-fairness.ts
  // for the math. Per-route freshness still lags; that requires
  // raising MONITOR_MAX_PER_SWEEP or relaxing per-site interval_minutes.
  const PER_SITE_PER_SWEEP = Math.max(
    1,
    Number(process.env.MONITOR_PER_SITE_PER_SWEEP) || 25
  );
  const MIN_PER_SITE_PER_SWEEP = Math.max(
    1,
    Number(process.env.MONITOR_MIN_PER_SITE_PER_SWEEP) || 1
  );

  const dueByWebsite = new Map<string, Route[]>();
  for (const r of dueAll) {
    const arr = dueByWebsite.get(r.website_id) ?? [];
    arr.push(r);
    dueByWebsite.set(r.website_id, arr);
  }

  // Sort within each site: stalest route first (NULL > oldest > newest).
  const routeStalenessCompare = (a: Route, b: Route) => {
    if (!a.last_checked_at && !b.last_checked_at) return 0;
    if (!a.last_checked_at) return -1;
    if (!b.last_checked_at) return 1;
    return a.last_checked_at.localeCompare(b.last_checked_at);
  };
  for (const list of dueByWebsite.values()) list.sort(routeStalenessCompare);

  // Sort sites by their stalest route first — drives pass 2 priority.
  const sortedSites = Array.from(dueByWebsite.entries()).sort(
    ([, aRoutes], [, bRoutes]) => routeStalenessCompare(aRoutes[0], bRoutes[0])
  );

  const dueBySite = new Map<string, Route[]>();
  let totalSelected = 0;

  // Pass 1 — fairness floor. Take MIN_PER_SITE from every site that
  // has any due route, in stalest order, until budget exhausted.
  // Touches the entire fleet each sweep so per-site Last-Checked
  // stays warm.
  for (const [siteId, routes] of sortedSites) {
    if (totalSelected >= MONITOR_MAX_PER_SWEEP) break;
    const remainingBudget = MONITOR_MAX_PER_SWEEP - totalSelected;
    const take = Math.min(
      routes.length,
      MIN_PER_SITE_PER_SWEEP,
      remainingBudget
    );
    if (take <= 0) continue;
    dueBySite.set(siteId, routes.slice(0, take));
    totalSelected += take;
  }
  const sitesTouchedPass1 = dueBySite.size;

  // Pass 2 — drain. Top up each site (in stalest order) to at most
  // PER_SITE_PER_SWEEP routes. The fattest stale sites get most of
  // the remaining budget.
  for (const [siteId, routes] of sortedSites) {
    if (totalSelected >= MONITOR_MAX_PER_SWEEP) break;
    const already = dueBySite.get(siteId)?.length ?? 0;
    const remainingBudget = MONITOR_MAX_PER_SWEEP - totalSelected;
    const more = Math.min(
      routes.length - already,
      PER_SITE_PER_SWEEP - already,
      remainingBudget
    );
    if (more <= 0) continue;
    dueBySite.set(siteId, routes.slice(0, already + more));
    totalSelected += more;
  }
  const due: Route[] = Array.from(dueBySite.values()).flat();

  const deferred = dueAll.length - due.length;
  if (deferred > 0) {
    console.log(
      `[monitor] sweep cap engaged — checking ${due.length} routes across ${dueBySite.size} sites ` +
        `(pass1 touched ${sitesTouchedPass1}, pass2 cap ${PER_SITE_PER_SWEEP}/site), ` +
        `deferred ${deferred} to next sweep`
    );
  }

  const sweepStarted = Date.now();
  let totalChecked = 0;

  // Collector for the per-sweep "immediate HTTP error" Slack message.
  // Workers push onto it (in-process, single-threaded — push is safe);
  // we flush once after Promise.all so all routes that flipped DOWN
  // in this sweep land in one consolidated message rather than 100
  // individual ones.
  const immediateDownCollector: ImmediateDownEntry[] = [];

  await Promise.all(
    Array.from(dueBySite.entries()).map(async ([websiteId, siteRoutes]) => {
      const websiteMaybe = websiteMap.get(websiteId);
      if (!websiteMaybe) return;
      const website = websiteMaybe;

      const concurrency = workersForSite(siteRoutes.length);
      const siteStart = Date.now();
      let i = 0;

      async function worker() {
        while (i < siteRoutes.length) {
          const idx = i++;
          const route = siteRoutes[idx];
          await globalSem.acquire();
          try {
            await checkAndRecord(_sb, website, route, immediateDownCollector);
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

      const elapsed = Date.now() - siteStart;
      if (elapsed > 30_000 || siteRoutes.length > 50) {
        console.log(
          `[monitor] ${website.name}: ${siteRoutes.length} routes in ${elapsed}ms (${concurrency} workers)`
        );
      }
    })
  );

  // Flush the immediate-error collector to Slack. Three-step:
  //   1. Filter by per-route cooldown — a route already notified
  //      within IMMEDIATE_COOLDOWN_MS is silenced this round.
  //   2. RE-PROBE each survivor (verification step). Only routes that
  //      are STILL 4xx/5xx AND not soft-404'ing make it into the
  //      Slack batch. Filters out transient flaps and routes whose
  //      true behaviour is a redirect-to-homepage we initially missed.
  //   3. Send. On success, stamp timestamps for only the verified
  //      routes so a flap doesn't burn the full 60-min cooldown.
  if (immediateDownCollector.length > 0) {
    try {
      const nowMs = Date.now();
      const eligible = immediateDownCollector.filter((e) => {
        const lastAt = lastImmediateNotifyByRoute.get(e.routeId) ?? 0;
        return nowMs - lastAt >= IMMEDIATE_COOLDOWN_MS;
      });
      const suppressed = immediateDownCollector.length - eligible.length;
      if (eligible.length === 0) {
        if (suppressed > 0) {
          console.log(
            `[monitor] immediate-down: ${suppressed} 4xx/5xx route(s) suppressed by cooldown (no Slack send)`
          );
        }
      } else {
        // ── Pass 2: verification re-probe ───────────────────────────
        // Each candidate gets one fresh HTTP probe (10s timeout, same
        // pingUrl the sweep uses). We share the global semaphore so
        // the verification doesn't crowd out monitor sweep workers.
        // A route is dropped if:
        //   * the re-probe came back UP (status='UP'), OR
        //   * the re-probe was a soft-404 (homepage redirect), OR
        //   * the re-probe failed at network/DNS level (statusCode
        //     null) — we only care about HTTP 4xx/5xx for this hook.
        // A route is kept if it's still 4xx/5xx AND not redirecting
        // to the site's homepage.
        const verified: ImmediateDownEntry[] = [];
        await Promise.all(
          eligible.map(async (e) => {
            await globalSem.acquire();
            try {
              // Find the site's base_url so soft-404 detection has the
              // homepage to compare against.
              const websiteRow = websiteMap.get(e.websiteId);
              const baseUrl = websiteRow?.base_url ?? e.websiteUrl;
              const probe = await pingUrl(e.fullUrl, 10_000);
              if (probe.status !== "DOWN") return; // UP — drop
              if (probe.statusCode == null) return; // network/dns — drop
              if (!(probe.statusCode >= 400 && probe.statusCode <= 599)) return;
              if (isHomepageRedirect(e.fullUrl, probe.finalUrl, baseUrl)) {
                return; // re-probe shows it's a soft-404 — drop
              }
              // Migration 015 — rules.csv allowlist. If the publisher
              // has listed this URL in their /rules.csv as an
              // intentional redirect, suppress the Slack alert
              // entirely. Pure additive filter; everything else
              // (monitoring_logs, alerts, email) is unaffected.
              try {
                const { isUrlInRulesCsv } = await import(
                  "@/services/redirectRulesCsv"
                );
                if (await isUrlInRulesCsv(e.websiteId, e.fullUrl)) {
                  console.log(
                    `[monitor] immediate-down: ${e.fullUrl} matches rules.csv — Slack suppressed`
                  );
                  return;
                }
              } catch {
                // rules.csv check failing should never block Slack —
                // fall through to the normal post path.
              }
              // Update the entry with the latest probe data so the
              // Slack message shows the most current code.
              verified.push({
                ...e,
                statusCode: probe.statusCode,
                errorMessage: probe.errorMessage,
              });
            } catch {
              // Verification itself failed — be conservative and drop.
              // Better to delay one cooldown cycle than spam a maybe.
            } finally {
              globalSem.release();
            }
          })
        );

        const droppedByVerification = eligible.length - verified.length;
        if (verified.length === 0) {
          console.log(
            `[monitor] immediate-down: ${eligible.length} 4xx/5xx route(s) dropped by verification re-probe (${suppressed} also suppressed by cooldown)`
          );
        } else {
          const { getSlackWebhookUrl, sendImmediateDownGroupedMessage } =
            await import("@/services/slack");
          const webhookUrl = await getSlackWebhookUrl();
          if (webhookUrl) {
            // Group by site, preserving order of first occurrence.
            const bySite = new Map<string, ImmediateDownEntry[]>();
            for (const e of verified) {
              const arr = bySite.get(e.websiteId) ?? [];
              arr.push(e);
              bySite.set(e.websiteId, arr);
            }
            const payload = {
              sites: Array.from(bySite.values()).map((entries) => ({
                websiteName: entries[0].websiteName,
                websiteUrl: entries[0].websiteUrl,
                routes: entries.map((e) => ({
                  path: e.routePath,
                  fullUrl: e.fullUrl,
                  statusCode: e.statusCode,
                  errorMessage: e.errorMessage,
                })),
              })),
            };
            const res = await sendImmediateDownGroupedMessage(
              webhookUrl,
              payload
            );
            if (!res.ok) {
              console.error(
                "[monitor] immediate-down Slack notify failed:",
                res.error
              );
            } else {
              // Stamp timestamps only on a confirmed-OK send AND
              // only for routes that survived verification, so a
              // transient flap doesn't burn the full 60-min cooldown.
              for (const e of verified) {
                lastImmediateNotifyByRoute.set(e.routeId, nowMs);
              }
              console.log(
                `[monitor] immediate-down Slack sent (${verified.length} verified route(s) across ${bySite.size} site(s), ${droppedByVerification} dropped by verification, ${suppressed} suppressed by cooldown)`
              );
            }
          } else {
            console.log(
              "[monitor] immediate-down: Slack webhook not configured, skipping"
            );
          }
        }
      }
    } catch (e) {
      console.error("[monitor] immediate-down Slack notify threw", e);
    }
  }

  console.log(
    `[monitor] sweep finished — ${totalChecked} routes across ${dueBySite.size} sites in ${Date.now() - sweepStarted}ms`
  );

  return { checked: totalChecked };
}
