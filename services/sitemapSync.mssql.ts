/**
 * MSSQL implementation of the sitemap auto-sync daemon tick.
 * Mirrors `services/sitemapSync.supabase.ts` line-for-line, but data
 * access flows through Kysely's `db` instead of the Supabase client.
 *
 * Reconciliation rules unchanged — see the supabase impl's docstring
 * for the contract:
 *   * Path in sitemap, missing from routes → INSERT (active)
 *   * Path in routes, gone from sitemap → set is_active=false
 *   * Path in both → leave alone (preserves manually-paused state)
 *   * Never DELETE — preserve alert/log history via FK integrity
 *
 * The `sb` parameter on the public functions is kept for signature
 * compat with `lib/cronDaemon.ts`, which passes a service-role
 * Supabase client. The MSSQL impl ignores it.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database as SbDatabase } from "@/types/database";
import { db } from "@/db";
import { stringifyJson } from "@/db/json";
import { fetchSitemapPaths } from "@/services/sitemap";
import { processSiteRedirect } from "@/services/siteRedirect";
import { filterPathsByRules } from "@/services/exclusionRules";

type Sb = SupabaseClient<SbDatabase>;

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
 * Sync one website. Mirrors syncOneWebsite in the supabase impl.
 */
export async function syncOneWebsite(
  _sb: Sb,
  websiteId: string
): Promise<SitemapAutoSyncResult> {
  // Fetch website fresh so we always read the latest etag /
  // last_modified before the conditional GET.
  const website = await db
    .selectFrom("hwm_websites")
    .selectAll()
    .where("id", "=", websiteId)
    .executeTakeFirst();

  if (!website) {
    return {
      websiteId,
      status: "error",
      added: [],
      deactivated: [],
      reactivated: [],
      total: 0,
      truncated: false,
      error: "website not found",
    };
  }

  const stamp = new Date().toISOString();

  // Migration 011 — check for a cross-domain 301/308 against base_url
  // BEFORE fetching the sitemap. If found and unconfirmed, we halt
  // here to avoid syncing the wrong domain's URLs onto this row. If
  // confirmed (2nd observation), processSiteRedirect already swapped
  // base_url and we continue against the new value.
  let effectiveBaseUrl = website.base_url;
  let effectiveSitemapUrl = website.sitemap_url;
  let effectiveEtag = website.sitemap_etag;
  let effectiveLastModified = website.sitemap_last_modified;
  try {
    const redirectOutcome = await processSiteRedirect(
      websiteId,
      website.base_url,
      website.interval_minutes
    );
    if (redirectOutcome.outcome === "pending") {
      const msg = `redirect pending (${redirectOutcome.confirmationCount}/2): → ${redirectOutcome.newBaseUrl}`;
      await db
        .updateTable("hwm_websites")
        .set({
          last_synced_at: stamp,
          sitemap_last_status: "error",
          sitemap_last_error: msg,
        })
        .where("id", "=", websiteId)
        .execute();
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
    if (redirectOutcome.outcome === "applied") {
      // processSiteRedirect already updated dbo.hwm_websites in a
      // transaction. Use the new base_url for the rest of this sync;
      // the cleared sitemap_url forces fresh discovery.
      effectiveBaseUrl = redirectOutcome.newBaseUrl;
      effectiveSitemapUrl = null;
      effectiveEtag = null;
      effectiveLastModified = null;
    }
    // 'none' and 'cleared' both mean "proceed normally".
  } catch (e) {
    // Detection should never block the sync on its own bugs. Log and
    // continue — the next cycle will retry.
    console.error("[sitemapSync] redirect detection failed", e);
  }

  try {
    const result = await fetchSitemapPaths(
      effectiveBaseUrl,
      effectiveSitemapUrl ?? undefined,
      {
        etag: effectiveEtag,
        lastModified: effectiveLastModified,
      }
    );

    if (result.notModified) {
      // 304 — touch last_synced_at and status, leave the diff/etag
      // columns alone so the dashboard still shows the last successful
      // pull's data.
      await db
        .updateTable("hwm_websites")
        .set({
          last_synced_at: stamp,
          sitemap_last_status: "unchanged",
          sitemap_last_error: null,
        })
        .where("id", "=", websiteId)
        .execute();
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

    // Apply user-defined exclusion rules (migration 014). Drops
    // any URL whose path matches an active rule (global or scoped
    // to this site). Match audit goes to dbo.hwm_exclusion_matches.
    const filtered = await filterPathsByRules(
      websiteId,
      effectiveBaseUrl,
      result.paths
    );
    if (filtered.rejected > 0) {
      console.log(
        `[sitemap] ${filtered.rejected} URL(s) excluded by user rules for ${website.name}`
      );
    }
    result.paths = filtered.kept;

    // Migration 015 — opportunistically refresh the site's rules.csv
    // every sitemap-sync cycle. Fire-and-forget: never blocks the
    // sitemap flow, never throws. Outcome is logged + persisted on
    // dbo.hwm_website_rules_csv_status so the website detail page can
    // surface fetch status to the user.
    void (async () => {
      try {
        const { fetchAndStoreRulesCsv } = await import(
          "@/services/redirectRulesCsv"
        );
        const r = await fetchAndStoreRulesCsv(websiteId, effectiveBaseUrl);
        if (r.status === "ok") {
          console.log(
            `[rules.csv] ${website.name}: loaded ${r.rules.length} rule(s) from ${r.url}`
          );
        } else if (r.status === "error") {
          console.log(
            `[rules.csv] ${website.name}: error ${r.error ?? ""} (${r.url})`
          );
        }
        // 'not_found' is silent — most sites don't publish a rules.csv.
      } catch (e) {
        console.error("[rules.csv] background fetch failed", e);
      }
    })();

    if (result.paths.length === 0) {
      // Empty result that wasn't a 304 — sitemap missing or unparseable.
      const msg = "Sitemap returned 0 URLs (missing or unparseable)";
      await db
        .updateTable("hwm_websites")
        .set({
          last_synced_at: stamp,
          sitemap_last_status: "error",
          sitemap_last_error: msg,
        })
        .where("id", "=", websiteId)
        .execute();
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

    // Read existing routes so we can compute the diff. MSSQL doesn't
    // have the Supabase 1000-row response cap; one query is fine.
    const existing = await db
      .selectFrom("hwm_routes")
      .select(["id", "path", "is_active"])
      .where("website_id", "=", websiteId)
      .execute();

    const sitemapSet = new Set(result.paths);
    const existingByPath = new Map(existing.map((r) => [r.path, r]));

    // 1. Brand-new paths → INSERT.
    const toInsert = result.paths
      .filter((p) => !existingByPath.has(p))
      .map((path) => ({
        website_id: websiteId,
        path,
        is_active: true,
      }));

    // 2. Active routes gone from sitemap → mark inactive.
    const toDeactivate = existing.filter(
      (r) => r.is_active && !sitemapSet.has(r.path)
    );

    // 3. Inactive routes that are back in the sitemap → reactivate.
    const toReactivate = existing.filter(
      (r) => !r.is_active && sitemapSet.has(r.path)
    );

    if (toInsert.length > 0) {
      await db.insertInto("hwm_routes").values(toInsert).execute();
    }
    if (toDeactivate.length > 0) {
      await db
        .updateTable("hwm_routes")
        .set({ is_active: false })
        .where(
          "id",
          "in",
          toDeactivate.map((r) => r.id)
        )
        .execute();
    }
    if (toReactivate.length > 0) {
      await db
        .updateTable("hwm_routes")
        .set({ is_active: true })
        .where(
          "id",
          "in",
          toReactivate.map((r) => r.id)
        )
        .execute();
    }

    const added = toInsert.map((r) => r.path);
    const deactivated = toDeactivate.map((r) => r.path);
    const reactivated = toReactivate.map((r) => r.path);

    // Migration 010: split the write. The full URL arrays go to the
    // append-only history table (dbo.hwm_sitemap_diffs), the website row
    // gets only a narrow counts summary. Keeps dbo.hwm_websites rows tiny
    // and avoids the off-row LOB UPDATE that contended with monitor
    // sweeps (the 2.1 s slow-query we hunted down).
    await db
      .insertInto("hwm_sitemap_diffs")
      .values({
        website_id: websiteId,
        diff_json: stringifyJson({
          at: stamp,
          added,
          deactivated,
          reactivated,
          total: result.total,
          truncated: result.truncated,
        }) as unknown as string,
      })
      .execute();

    await db
      .updateTable("hwm_websites")
      .set({
        last_synced_at: stamp,
        sitemap_url: result.sitemapUrl,
        sitemap_etag: result.etag ?? null,
        sitemap_last_modified: result.lastModified ?? null,
        sitemap_last_status: "ok",
        sitemap_last_error: null,
        sitemap_last_diff_summary: stringifyJson({
          at: stamp,
          added: added.length,
          deactivated: deactivated.length,
          reactivated: reactivated.length,
          total: result.total,
          // Match the shape FOR JSON produced during backfill so a
          // backfilled row and a freshly-written row are indistinguishable.
          truncated: result.truncated ? 1 : 0,
        }) as unknown as string | null,
      })
      .where("id", "=", websiteId)
      .execute();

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
    // Best-effort failure stamp — don't let an UPDATE error mask the
    // original cause.
    try {
      await db
        .updateTable("hwm_websites")
        .set({
          last_synced_at: stamp,
          sitemap_last_status: "error",
          sitemap_last_error: msg,
        })
        .where("id", "=", websiteId)
        .execute();
    } catch {
      /* swallow — we're already in the error path */
    }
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
 * Sequential rather than parallel — each sync is a network fetch + a
 * few DB writes, and concurrency isn't worth the complexity at our
 * volumes.
 */
export async function runSitemapSyncTick(_sb: Sb): Promise<{
  scanned: number;
  results: SitemapAutoSyncResult[];
}> {
  const candidates = await db
    .selectFrom("hwm_websites")
    .select([
      "id",
      "last_synced_at",
      "sitemap_sync_interval_hours",
      "sitemap_auto_sync",
      "is_active",
    ])
    .where("is_active", "=", true)
    .where("sitemap_auto_sync", "=", true)
    .execute();

  const now = Date.now();
  const due = candidates.filter((w) => {
    const intervalMs =
      Math.max(1, w.sitemap_sync_interval_hours ?? 6) * 3_600_000;
    if (!w.last_synced_at) return true;
    return now - new Date(w.last_synced_at).getTime() >= intervalMs;
  });

  const results: SitemapAutoSyncResult[] = [];
  for (const w of due) {
    const r = await syncOneWebsite(_sb, w.id);
    results.push(r);
  }
  return { scanned: due.length, results };
}

/**
 * Sync every active website, but in waves rather than one big burst.
 *
 * The old "sync all 368 sites in one go every 15 min" design pegged
 * the SQL pool for the full 4–7 min sweep, starving the uptime
 * monitor's writes. The fix preserves the user-visible promise — every
 * site is still synced once per 15-min scheduler tick — by splitting
 * the work into N equal waves spaced WAVE_DELAY_MS apart:
 *
 *   t=0:00   wave 1 (74 sites)   ─┐
 *            <quiet ~2 min>       │
 *   t=2:30   wave 2 (74 sites)    │  one full 15-min
 *            <quiet ~2 min>       ├> scheduler dispatch
 *   t=5:00   wave 3 (74 sites)    │
 *            ...                  │
 *   t=12:00  wave 5 (74 sites)   ─┘
 *
 * Within each wave the existing 8-way concurrency processes sites in
 * parallel — so a 74-site wave finishes in ~45 s, then we hand the
 * DB back to the monitor for ~2 min before the next wave starts.
 *
 * Tuning (env):
 *   SITEMAP_SYNC_WAVE_COUNT     — number of waves per dispatch (default 5)
 *   SITEMAP_SYNC_WAVE_DELAY_MS  — gap between waves (default 150_000 = 2.5 min)
 *   SITEMAP_SYNC_CONCURRENCY    — parallel workers per wave (default 8)
 */
const SITEMAP_SYNC_CONCURRENCY = Math.max(
  1,
  Number(process.env.SITEMAP_SYNC_CONCURRENCY) || 8
);
const SITEMAP_SYNC_WAVE_COUNT = Math.max(
  1,
  Number(process.env.SITEMAP_SYNC_WAVE_COUNT) || 5
);
const SITEMAP_SYNC_WAVE_DELAY_MS = Math.max(
  0,
  Number(process.env.SITEMAP_SYNC_WAVE_DELAY_MS) || 150_000
);

export async function runSitemapSyncForAllSites(): Promise<{
  scanned: number;
  results: SitemapAutoSyncResult[];
}> {
  const sites = await db
    .selectFrom("hwm_websites")
    .select(["id"])
    .where("is_active", "=", true)
    .orderBy("id", "asc") // stable order so wave assignment is deterministic
    .execute();

  if (sites.length === 0) {
    return { scanned: 0, results: [] };
  }

  const waveCount = Math.min(SITEMAP_SYNC_WAVE_COUNT, sites.length);
  const waveSize = Math.ceil(sites.length / waveCount);
  const results: SitemapAutoSyncResult[] = [];

  for (let w = 0; w < waveCount; w++) {
    const slice = sites.slice(w * waveSize, (w + 1) * waveSize);
    if (slice.length === 0) break;

    const waveStart = Date.now();
    let cursor = 0;
    async function worker() {
      while (cursor < slice.length) {
        const idx = cursor++;
        // syncOneWebsite ignores `_sb` in the MSSQL impl.
        const r = await syncOneWebsite(null as unknown as Sb, slice[idx].id);
        results.push(r);
      }
    }
    const workers = Array.from(
      { length: Math.min(SITEMAP_SYNC_CONCURRENCY, slice.length) },
      worker
    );
    await Promise.all(workers);

    console.log(
      `[sitemap:wave] ${w + 1}/${waveCount} — ${slice.length} sites in ${
        Date.now() - waveStart
      }ms`
    );

    // Sleep between waves so the DB pool has room for monitor writes.
    // Skip the sleep after the last wave — we're done.
    if (w < waveCount - 1 && SITEMAP_SYNC_WAVE_DELAY_MS > 0) {
      await new Promise((r) => setTimeout(r, SITEMAP_SYNC_WAVE_DELAY_MS));
    }
  }

  return { scanned: sites.length, results };
}
