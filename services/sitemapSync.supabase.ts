/**
 * Auto-sync sitemaps on a schedule.
 *
 * The user-triggered "Sync sitemap" button (services/routes.ts::syncSitemap)
 * runs through the user-scoped Supabase client; this module is the
 * background-daemon counterpart — it takes a service-role client, picks
 * websites that are due for a poll, and reconciles routes.
 *
 * Reconciliation rules:
 *   - Path is in sitemap but not in `routes`        → INSERT (active)
 *   - Path is in `routes` but not in sitemap        → UPDATE is_active=false
 *   - Path is in both                               → leave alone (don't
 *                                                     touch is_active so a
 *                                                     manually-paused route
 *                                                     stays paused)
 *
 * We never DELETE routes — keeping the row preserves alert history and
 * monitoring_logs FK integrity. Inactive routes don't get monitored but
 * stay in the DB.
 *
 * HTTP-conditional fetching: each website stores the last ETag and
 * Last-Modified seen on a successful sync. The next poll sends them as
 * If-None-Match / If-Modified-Since; a 304 response means "unchanged" and
 * we skip parsing entirely. For a site with thousands of URLs polled every
 * 6h, this is the difference between a 100ms HEAD-style probe and a
 * multi-megabyte parse.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { fetchSitemapPaths } from "@/services/sitemap";

type SbClient = SupabaseClient<Database>;

export interface SitemapAutoSyncResult {
  websiteId: string;
  status: "ok" | "unchanged" | "error";
  added: string[];
  deactivated: string[];
  reactivated: string[];
  total: number;
  truncated: boolean;
  error?: string;
}

/**
 * Sync one website. The website row is fetched fresh inside this function
 * so the caller doesn't have to pass it (and so we always read the latest
 * etag / last_modified before sending the conditional GET).
 */
export async function syncOneWebsite(
  sb: SbClient,
  websiteId: string
): Promise<SitemapAutoSyncResult> {
  const { data: website, error: wErr } = await sb
    .from("websites")
    .select("*")
    .eq("id", websiteId)
    .maybeSingle();
  if (wErr || !website) {
    return {
      websiteId,
      status: "error",
      added: [],
      deactivated: [],
      reactivated: [],
      total: 0,
      truncated: false,
      error: wErr?.message ?? "website not found",
    };
  }

  const stamp = new Date().toISOString();

  try {
    const result = await fetchSitemapPaths(
      website.base_url,
      website.sitemap_url ?? undefined,
      {
        etag: website.sitemap_etag,
        lastModified: website.sitemap_last_modified,
      }
    );

    if (result.notModified) {
      // Server confirmed nothing changed since our last successful pull.
      // Touch last_synced_at so the dashboard reflects the live check, but
      // leave the diff/state columns alone.
      await sb
        .from("websites")
        .update({
          last_synced_at: stamp,
          sitemap_last_status: "unchanged",
          sitemap_last_error: null,
        })
        .eq("id", websiteId);
      return {
        websiteId,
        status: "unchanged",
        added: [],
        deactivated: [],
        reactivated: [],
        total: 0,
        truncated: false,
      };
    }

    if (result.paths.length === 0) {
      // Empty result that wasn't a 304 — sitemap is missing or unparseable.
      const msg = "Sitemap returned 0 URLs (missing or unparseable)";
      await sb
        .from("websites")
        .update({
          last_synced_at: stamp,
          sitemap_last_status: "error",
          sitemap_last_error: msg,
        })
        .eq("id", websiteId);
      return {
        websiteId,
        status: "error",
        added: [],
        deactivated: [],
        reactivated: [],
        total: 0,
        truncated: false,
        error: msg,
      };
    }

    // Read existing routes so we can compute the diff. Paginate
    // through in 1000-row chunks so a site with thousands of routes
    // doesn't silently lose its tail to Supabase's response cap —
    // a missed row would be re-inserted as "new" on every sync.
    const PAGE_SIZE = 1000;
    const existing: Array<{ id: string; path: string; is_active: boolean }> =
      [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const { data: chunk, error: existErr } = await sb
        .from("routes")
        .select("id, path, is_active")
        .eq("website_id", websiteId)
        .range(offset, offset + PAGE_SIZE - 1);
      if (existErr) throw existErr;
      if (!chunk || chunk.length === 0) break;
      existing.push(...chunk);
      if (chunk.length < PAGE_SIZE) break;
    }

    const sitemapSet = new Set(result.paths);
    const existingByPath = new Map(
      (existing ?? []).map((r) => [r.path, r])
    );

    // 1. Brand-new paths → INSERT.
    const toInsert = result.paths
      .filter((p) => !existingByPath.has(p))
      .map((path) => ({
        website_id: websiteId,
        path,
        is_active: true,
      }));

    // 2. Paths gone from sitemap → mark inactive (but only if they're
    //    currently active; preserve manually-paused state).
    const toDeactivate = (existing ?? []).filter(
      (r) => r.is_active && !sitemapSet.has(r.path)
    );

    // 3. Paths returning to sitemap that we'd previously deactivated due
    //    to absence → reactivate. This handles the case where a CMS
    //    accidentally drops a URL one day and adds it back the next.
    //    We only flip if it's currently inactive AND in the sitemap.
    const toReactivate = (existing ?? []).filter(
      (r) => !r.is_active && sitemapSet.has(r.path)
    );

    if (toInsert.length > 0) {
      const { error } = await sb.from("routes").insert(toInsert);
      if (error) throw error;
    }
    if (toDeactivate.length > 0) {
      const { error } = await sb
        .from("routes")
        .update({ is_active: false })
        .in(
          "id",
          toDeactivate.map((r) => r.id)
        );
      if (error) throw error;
    }
    if (toReactivate.length > 0) {
      const { error } = await sb
        .from("routes")
        .update({ is_active: true })
        .in(
          "id",
          toReactivate.map((r) => r.id)
        );
      if (error) throw error;
    }

    const added = toInsert.map((r) => r.path);
    const deactivated = toDeactivate.map((r) => r.path);
    const reactivated = toReactivate.map((r) => r.path);

    await sb
      .from("websites")
      .update({
        last_synced_at: stamp,
        sitemap_url: result.sitemapUrl,
        sitemap_etag: result.etag ?? null,
        sitemap_last_modified: result.lastModified ?? null,
        sitemap_last_status: "ok",
        sitemap_last_error: null,
        sitemap_last_diff: {
          at: stamp,
          added,
          deactivated,
          reactivated,
          total: result.total,
          truncated: result.truncated,
        },
      })
      .eq("id", websiteId);

    return {
      websiteId,
      status: "ok",
      added,
      deactivated,
      reactivated,
      total: result.total,
      truncated: result.truncated,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await sb
      .from("websites")
      .update({
        last_synced_at: stamp,
        sitemap_last_status: "error",
        sitemap_last_error: msg,
      })
      .eq("id", websiteId);
    return {
      websiteId,
      status: "error",
      added: [],
      deactivated: [],
      reactivated: [],
      total: 0,
      truncated: false,
      error: msg,
    };
  }
}

/**
 * Pick websites due for a sitemap poll and run them sequentially.
 *
 * "Due" = is_active AND sitemap_auto_sync AND
 *         (last_synced_at IS NULL OR
 *          age(last_synced_at) >= sitemap_sync_interval_hours).
 *
 * We run sequentially (not in parallel) because each sync is a network
 * fetch + a few DB writes — concurrency isn't worth the complexity at
 * the volumes we deal with (low hundreds of sites max), and serial keeps
 * the daemon's outbound bandwidth predictable.
 */
export async function runSitemapSyncTick(sb: SbClient): Promise<{
  scanned: number;
  results: SitemapAutoSyncResult[];
}> {
  const { data: candidates, error } = await sb
    .from("websites")
    .select(
      "id, last_synced_at, sitemap_sync_interval_hours, sitemap_auto_sync, is_active"
    )
    .eq("is_active", true)
    .eq("sitemap_auto_sync", true);
  if (error) throw error;

  const now = Date.now();
  const due = (candidates ?? []).filter((w) => {
    const intervalMs =
      Math.max(1, w.sitemap_sync_interval_hours ?? 6) * 3_600_000;
    if (!w.last_synced_at) return true;
    return now - new Date(w.last_synced_at).getTime() >= intervalMs;
  });

  const results: SitemapAutoSyncResult[] = [];
  for (const w of due) {
    const r = await syncOneWebsite(sb, w.id);
    results.push(r);
  }
  return { scanned: due.length, results };
}

/**
 * Sync EVERY active website right now, regardless of per-site
 * `sitemap_auto_sync` or `sitemap_sync_interval_hours`. Used by the
 * global scheduler when the user has the sitemap job enabled — the
 * scheduler is the cadence source of truth, not the per-site columns.
 */
export async function runSitemapSyncForAllSites(): Promise<{
  scanned: number;
  results: SitemapAutoSyncResult[];
}> {
  // Use the service-role client locally — daemon callers don't pass sb.
  const { createServiceClient } = await import("@/lib/supabase/server");
  const sb = createServiceClient() as unknown as SbClient;

  const { data: sites, error } = await sb
    .from("websites")
    .select("id")
    .eq("is_active", true);
  if (error) throw error;

  const results: SitemapAutoSyncResult[] = [];
  for (const w of sites ?? []) {
    const r = await syncOneWebsite(sb, w.id);
    results.push(r);
  }
  return { scanned: sites?.length ?? 0, results };
}
