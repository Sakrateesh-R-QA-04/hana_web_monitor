/**
 * Cross-domain site redirect detection + auto-apply.
 *
 * The problem this solves:
 *   `fetch(url)` follows redirects by default. If a website's
 *   base_url permanently moves to a new domain (HTTP 301/308), the
 *   sitemap fetcher silently chases the redirect and starts syncing
 *   the NEW site's sitemap into routes belonging to the OLD site row.
 *   Everything looks fine on the surface; alerts, dashboards, and
 *   per-route history all become misattributed.
 *
 *   Real example seen in the wild:
 *     http://flowerplenty.com/  → 301 → https://www.tomstowersflowers.com/
 *
 * The policy:
 *   1. Detect a cross-domain 301/308 against `website.base_url`.
 *   2. Record it in dbo.hwm_site_redirects with confirmation_count=1,
 *      state='pending'. Halt the sitemap sync for this run.
 *   3. On the next sync cycle, if the SAME new_base_url is observed
 *      again, bump confirmation_count. When it reaches 2, auto-apply:
 *      swap `websites.base_url`, clear sitemap discovery state, mark
 *      the redirect row as 'applied'. The CURRENT sync then continues
 *      against the new base_url so we don't waste a 15-min cycle.
 *   4. If a later observation finds a DIFFERENT target, reset the
 *      pending row (count=1, new target replaced) — defends against
 *      flapping/load-balancer-style redirects.
 *   5. If a later observation finds NO redirect (200/2xx on the
 *      original base_url), stamp the pending row as 'cleared' — the
 *      site came back; preserve the audit trail.
 *
 *   UI users can also force-apply a pending row at count=1 via the
 *   apply endpoint; `applied_by` distinguishes manual vs auto.
 *
 * Why 301/308 specifically:
 *   These are HTTP-permanent. 302/303/307 are temporary by spec — we
 *   ignore them to avoid swapping base_url on a maintenance redirect.
 */
import { db } from "@/db";

// HTTP codes we treat as a permanent move. Spec-aligned.
const PERMANENT_REDIRECT_CODES = new Set([301, 308]);

// Auto-apply threshold. Hardcoded for now; if we ever want it per-site
// or env-tunable, this is the knob.
const AUTO_APPLY_AT_CONFIRMATION = 2;

const PROBE_TIMEOUT_MS = 10_000;

// Three-state probe outcome. The original two-state design (return the
// detection or null) had a critical ambiguity: null collapsed
// "successfully reached the site, no redirect" and "couldn't reach the
// site at all" into the same value. processSiteRedirect interpreted
// both as "the redirect is gone" and cleared pending rows, so one
// flaky outbound probe across the cadence was enough to wipe out a
// confirmed-once redirect. Seen in the wild on flowerplenty.com → see
// the post-mortem comment on the `cleared` branch below.
export type DetectionResult =
  | { kind: "redirect"; to: string; statusCode: number }
  | { kind: "no_redirect" } // confirmed 2xx (or 3xx non-permanent / same-host)
  | { kind: "probe_failed"; reason: string }; // timeout / DNS / TCP error

export type ProcessOutcome =
  | { outcome: "none" }
  | { outcome: "pending"; newBaseUrl: string; confirmationCount: number }
  | { outcome: "applied"; newBaseUrl: string }
  | { outcome: "cleared" }
  // The probe couldn't decide. Pending rows are NOT cleared. Callers
  // treat this like 'none' for control flow — proceed with sitemap
  // sync against the current base_url, retry on the next cadence tick.
  | { outcome: "probe_failed"; reason: string };

/**
 * Probe the given URL once with `redirect: 'manual'` and report whether
 * it returns a permanent cross-domain redirect.
 *
 *   * Same-host redirects (e.g. `example.com` → `www.example.com`) are
 *     reported normally — they ARE host changes and the base_url
 *     should pick up the canonical form.
 *   * Path-only redirects (e.g. `/` → `/store/`) are NOT reported as a
 *     site redirect; the host didn't change.
 *   * Returns null on any network error or on non-301/308 responses.
 */
export async function detectSiteRedirect(
  baseUrl: string
): Promise<DetectionResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(baseUrl, {
      method: "GET",
      redirect: "manual",
      signal: controller.signal,
      headers: { "user-agent": "MonitoringSystemBot/1.0 (+redirect check)" },
      cache: "no-store",
    });
    // Got a response — from here on we KNOW whether the site is
    // redirecting or not. All "no_redirect" returns below are honest.
    if (!PERMANENT_REDIRECT_CODES.has(res.status)) return { kind: "no_redirect" };
    const loc = res.headers.get("location");
    if (!loc) return { kind: "no_redirect" };
    let absolute: URL;
    try {
      absolute = new URL(loc, baseUrl);
    } catch {
      return { kind: "no_redirect" };
    }
    const orig = new URL(baseUrl);
    if (absolute.host === orig.host) {
      // Same-host redirect (path-only or canonical). Not a domain move.
      return { kind: "no_redirect" };
    }
    return { kind: "redirect", to: absolute.toString(), statusCode: res.status };
  } catch (err) {
    // Network error, DNS failure, AbortError on timeout. We can't say
    // anything about whether the site is redirecting; signal probe_failed
    // so the caller leaves any pending row alone.
    const reason =
      err instanceof Error
        ? err.name === "AbortError"
          ? `timeout after ${PROBE_TIMEOUT_MS}ms`
          : err.message
        : "unknown error";
    return { kind: "probe_failed", reason };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Inspect the current redirect state for a website and apply the
 * two-observation policy. Called from:
 *   * the monitor sweep, gated by each site's `interval_minutes`
 *     (the cadence source post-migration 013), and
 *   * the sitemap-sync entry points, still — manual [Sync sitemap]
 *     clicks should observe too.
 *
 * `intervalMinutes` rate-limits confirmation bumps so two callers
 * firing in the same window don't double-count. The count only
 * advances if at least `intervalMinutes * 60s` have passed since the
 * pending row's `last_seen_at`. Earlier callers just refresh
 * `last_seen_at` without bumping.
 *
 * Side effect: every call stamps `websites.last_redirect_check_at`,
 * which is what the monitor sweep uses to decide whether to call us.
 *
 * Returns an outcome the caller acts on:
 *   * 'none'     — no redirect, continue sitemap sync against baseUrl
 *   * 'pending'  — caller MUST halt the sitemap fetch; the row is
 *                  stored, awaiting another confirmation
 *   * 'applied'  — base_url was just swapped; caller should continue
 *                  sitemap sync against `newBaseUrl`
 *   * 'cleared'  — a previously-pending redirect went away; continue
 *                  normally against baseUrl
 *
 * Atomic via a Kysely transaction on the apply path so a race between
 * two sweeps can't double-apply.
 */
export async function processSiteRedirect(
  websiteId: string,
  baseUrl: string,
  intervalMinutes: number
): Promise<ProcessOutcome> {
  const detection = await detectSiteRedirect(baseUrl);
  const now = new Date();

  // Stamp the site as checked, regardless of detection outcome — even
  // on probe failure we advance the cadence so we don't tight-loop
  // probing a flaky host every sweep. The next interval will retry.
  await db
    .updateTable("hwm_websites")
    .set({ last_redirect_check_at: now })
    .where("id", "=", websiteId)
    .execute();

  // Probe failed (timeout / DNS / TCP). We can't tell whether the
  // redirect is gone or just unreachable, so do nothing to any pending
  // row. POST-MORTEM: a previous version cleared pending rows on null
  // and got bitten — a single flaky probe across the cadence wiped out
  // confirmed-once redirects (flowerplenty.com → tomstowersflowers.com
  // observed in production).
  if (detection.kind === "probe_failed") {
    return { outcome: "probe_failed", reason: detection.reason };
  }

  const pending = await db
    .selectFrom("hwm_site_redirects")
    .where("website_id", "=", websiteId)
    .where("state", "=", "pending")
    .orderBy("detected_at", "desc")
    .selectAll()
    .executeTakeFirst();

  if (detection.kind === "no_redirect") {
    if (pending) {
      // Honest clear — we got a real response and it wasn't a redirect.
      // Also wipe a stale "redirect pending …" sitemap_last_error so
      // the website-detail card doesn't show the two displays
      // disagreeing until the next sitemap sync runs.
      await db.transaction().execute(async (trx) => {
        await trx
          .updateTable("hwm_site_redirects")
          .set({ state: "cleared", resolved_at: now })
          .where("id", "=", pending.id)
          .execute();
        await trx
          .updateTable("hwm_websites")
          .set({ sitemap_last_error: null })
          .where("id", "=", websiteId)
          .where("sitemap_last_error", "like", "redirect pending%")
          .execute();
      });
      return { outcome: "cleared" };
    }
    return { outcome: "none" };
  }

  // detection.kind === "redirect" from here on.
  const detected = { to: detection.to, statusCode: detection.statusCode };

  if (!pending) {
    await db
      .insertInto("hwm_site_redirects")
      .values({
        website_id: websiteId,
        old_base_url: baseUrl,
        new_base_url: detected.to,
        status_code: detected.statusCode,
        last_seen_at: now,
      })
      .execute();
    return {
      outcome: "pending",
      newBaseUrl: detected.to,
      confirmationCount: 1,
    };
  }

  if (pending.new_base_url !== detected.to) {
    // Flapping / different target — reset the row to count=1 with the
    // new target. The interval gate doesn't apply here; a fresh target
    // is intrinsically a new observation.
    await db
      .updateTable("hwm_site_redirects")
      .set({
        new_base_url: detected.to,
        status_code: detected.statusCode,
        confirmation_count: 1,
        last_seen_at: now,
      })
      .where("id", "=", pending.id)
      .execute();
    return {
      outcome: "pending",
      newBaseUrl: detected.to,
      confirmationCount: 1,
    };
  }

  // Same target — interval gate decides whether this observation
  // counts as a fresh confirmation or just a refresh-of-last-seen.
  // Subtract a small slack so a sweep that fires ~50 ms early
  // (clock drift, sub-second gymnastics) still counts.
  const intervalMs = Math.max(60_000, intervalMinutes * 60_000) - 1_000;
  const lastSeenMs = new Date(pending.last_seen_at).getTime();
  const elapsedMs = now.getTime() - lastSeenMs;

  if (elapsedMs < intervalMs) {
    // Too soon — just refresh last_seen_at, don't bump count.
    await db
      .updateTable("hwm_site_redirects")
      .set({ last_seen_at: now })
      .where("id", "=", pending.id)
      .execute();
    return {
      outcome: "pending",
      newBaseUrl: detected.to,
      confirmationCount: pending.confirmation_count,
    };
  }

  const nextCount = pending.confirmation_count + 1;

  if (nextCount < AUTO_APPLY_AT_CONFIRMATION) {
    await db
      .updateTable("hwm_site_redirects")
      .set({ confirmation_count: nextCount, last_seen_at: now })
      .where("id", "=", pending.id)
      .execute();
    return {
      outcome: "pending",
      newBaseUrl: detected.to,
      confirmationCount: nextCount,
    };
  }

  // Two-observation threshold reached — auto-apply.
  await db.transaction().execute(async (trx) => {
    await trx
      .updateTable("hwm_site_redirects")
      .set({
        confirmation_count: nextCount,
        last_seen_at: now,
        resolved_at: now,
        state: "applied",
        applied_by: "auto-confirmed",
      })
      .where("id", "=", pending.id)
      .execute();

    // Compute whether to also rename. If the current `name` looks like
    // the OLD host (i.e. it was auto-generated from the URL), update
    // it to the new host so the websites list isn't searching for one
    // name while the URL says another. Custom names are preserved.
    const renameUpdate = await computeNameRename(trx, websiteId, detected.to);

    await trx
      .updateTable("hwm_websites")
      .set({
        base_url: detected.to,
        // Force fresh sitemap discovery against the new domain.
        sitemap_url: null,
        sitemap_etag: null,
        sitemap_last_modified: null,
        ...renameUpdate,
      })
      .where("id", "=", websiteId)
      .execute();
  });
  return { outcome: "applied", newBaseUrl: detected.to };
}

/**
 * Build a name-rename patch when (and only when) the website's current
 * `name` looks like the host of its current `base_url`. That signals
 * it was auto-generated at site-creation time and the user hasn't
 * customised it. If the name is anything else (e.g. "Main Street
 * Florist") we leave it alone — overwriting a user-chosen display
 * name on a redirect would be a surprise.
 *
 * Comparison strips a leading `www.` so the redirect from
 * `www.example.com` → `example.com` (canonicalization) also picks up
 * the rename. Case-insensitive throughout.
 *
 * Returns an empty object when no rename should happen, so callers
 * can spread the result into their UPDATE .set({...}) safely.
 */
async function computeNameRename(
  trx: typeof db,
  websiteId: string,
  newBaseUrl: string
): Promise<{ name?: string }> {
  try {
    const w = await trx
      .selectFrom("hwm_websites")
      .select(["name", "base_url"])
      .where("id", "=", websiteId)
      .executeTakeFirst();
    if (!w) return {};
    const strip = (h: string) => h.replace(/^www\./i, "").toLowerCase();
    const oldHost = strip(new URL(w.base_url).host);
    const currentName = w.name.toLowerCase();
    const looksUrlStyle =
      currentName === oldHost || strip(currentName) === oldHost;
    if (!looksUrlStyle) return {};
    const newHost = strip(new URL(newBaseUrl).host);
    if (!newHost || newHost === oldHost) return {};
    return { name: newHost };
  } catch {
    return {};
  }
}

/**
 * Cheap "is this site due for a redirect check?" predicate. Used by
 * the monitor sweep so we don't HTTP-probe every site every 60-s tick;
 * we only probe once per site's own interval_minutes.
 */
export function isRedirectCheckDue(
  lastCheckedAt: string | Date | null,
  intervalMinutes: number
): boolean {
  if (!lastCheckedAt) return true;
  const last = new Date(lastCheckedAt).getTime();
  const intervalMs = Math.max(60_000, intervalMinutes * 60_000) - 1_000;
  return Date.now() - last >= intervalMs;
}

/**
 * Manual force-apply, invoked from the UI's [Apply now] button. Skips
 * the confirmation_count gate — the user has signed off on the swap.
 * Throws if the redirect is already resolved (applied or cleared).
 */
export async function forceApplySiteRedirect(
  redirectId: number,
  appliedByEmail: string
): Promise<{ websiteId: string; newBaseUrl: string }> {
  const row = await db
    .selectFrom("hwm_site_redirects")
    .where("id", "=", redirectId)
    .selectAll()
    .executeTakeFirst();
  if (!row) throw new Error("redirect not found");
  if (row.state !== "pending") {
    throw new Error(`redirect is already ${row.state}`);
  }
  const now = new Date();
  await db.transaction().execute(async (trx) => {
    await trx
      .updateTable("hwm_site_redirects")
      .set({
        last_seen_at: now,
        resolved_at: now,
        state: "applied",
        applied_by: appliedByEmail,
      })
      .where("id", "=", redirectId)
      .execute();
    const renameUpdate = await computeNameRename(
      trx,
      row.website_id,
      row.new_base_url
    );
    await trx
      .updateTable("hwm_websites")
      .set({
        base_url: row.new_base_url,
        sitemap_url: null,
        sitemap_etag: null,
        sitemap_last_modified: null,
        ...renameUpdate,
      })
      .where("id", "=", row.website_id)
      .execute();
  });
  return { websiteId: row.website_id, newBaseUrl: row.new_base_url };
}

/**
 * Read the redirect history for a website, newest first. Used by the
 * website detail page's <SiteRedirects> card. Returns all states so
 * the UI can render pending + applied + cleared in a single list.
 */
export interface SiteRedirectRow {
  id: number;
  website_id: string;
  old_base_url: string;
  new_base_url: string;
  status_code: number;
  confirmation_count: number;
  detected_at: string;
  last_seen_at: string;
  state: "pending" | "applied" | "cleared";
  resolved_at: string | null;
  applied_by: string | null;
}

export async function listSiteRedirects(
  websiteId: string,
  limit = 25
): Promise<SiteRedirectRow[]> {
  const rows = await db
    .selectFrom("hwm_site_redirects")
    .where("website_id", "=", websiteId)
    .orderBy("detected_at", "desc")
    .selectAll()
    .offset(0)
    .fetch(limit)
    .execute();
  return rows as unknown as SiteRedirectRow[];
}
