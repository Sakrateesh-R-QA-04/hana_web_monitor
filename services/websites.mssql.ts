/**
 * MSSQL implementation of the websites CRUD service — Phase 1 template.
 *
 * This file mirrors `services/websites.ts` (the Supabase version) line-
 * for-line so you can compare the two and apply the same translation
 * pattern to other service files (routes.ts, monitor.ts, etc.).
 *
 * Pattern recap:
 *   * `sb.from("websites").select("*")` → `db.selectFrom("hwm_websites").selectAll()`
 *   * `.eq("id", id)` → `.where("id", "=", id)`
 *   * `.order("created_at", { ascending: false })` → `.orderBy("created_at", "desc")`
 *   * `.maybeSingle()` → `.executeTakeFirst()`  (returns row | undefined)
 *   * `.single()` → `.executeTakeFirstOrThrow()` (throws if 0 rows)
 *   * `.insert({...}).select("*").single()` → `.insertInto(...).values(...).output...` (see notes)
 *   * `.rpc("name", {...})` → `sql\`EXEC dbo.name @p1=${arg}\`.execute(db)`
 *   * `.update({...}).eq("id", id)` → `db.updateTable("hwm_websites").set({...}).where("id", "=", id)`
 *
 * Auth: Phase 1 keeps Supabase Auth as-is (we replace it in Phase 2).
 * `requireUserId()` still asks Supabase for the current user; only the
 * data-access calls have moved.
 *
 * JSON columns: redirect_map and sitemap_last_diff_summary are
 * nvarchar(max) / nvarchar(400) in MSSQL. Use parseJson()/stringifyJson()
 * from db/json.ts to round-trip through JS objects safely. (The full
 * sitemap diff lives in dbo.hwm_sitemap_diffs, not on the website row.)
 *
 * SAFETY NOTE: this file is `*.mssql.ts` — a side-by-side copy. The
 * original `services/websites.ts` is unchanged. Switch over a single
 * page at a time (e.g. import from this file in one route handler)
 * to validate behaviour before deleting the Supabase version.
 */
import { z } from "zod";
import { redirect } from "next/navigation";
import { sql } from "kysely";
import { db } from "@/db";
import { parseJson, stringifyJson } from "@/db/json";
import { dedupeUrlKey, normalizeUrl, pgError } from "@/lib/utils";
import type {
  WebsitesTable,
  RedirectMapEntry,
  SitemapDiffSummary,
} from "@/db/schema";
import type { Selectable } from "kysely";

// ── Domain types — matched to the existing Supabase shapes ───────────
// Selectable<WebsitesTable> includes Generated<T> unwrapped to T.
// Cast JSON columns from raw text → typed objects via toWebsite() below.
type WebsiteRow = Selectable<WebsitesTable>;

export type Website = Omit<
  WebsiteRow,
  "redirect_map" | "sitemap_last_diff_summary"
> & {
  redirect_map: RedirectMapEntry[];
  sitemap_last_diff_summary: SitemapDiffSummary | null;
};

export type WebsiteUptimeStats = {
  website_id: string;
  user_id: string;
  uptime_24h: number;
  avg_response_ms_24h: number;
  checks_24h: number;
  route_count: number;
  routes_down: number;
};

/** Convert a raw DB row to the typed shape the app uses. Timestamp
 *  Date→ISO conversion happens in the DateToIsoStringPlugin attached
 *  to the Kysely instance (see db/index.ts), so all we do here is parse
 *  the JSON-text columns into objects. */
function toWebsite(r: WebsiteRow): Website {
  return {
    ...r,
    redirect_map: parseJson<RedirectMapEntry[]>(r.redirect_map, []) ?? [],
    sitemap_last_diff_summary: parseJson<SitemapDiffSummary>(
      r.sitemap_last_diff_summary
    ),
  };
}

const urlString = z
  .string()
  .min(3)
  .transform(normalizeUrl)
  .refine((v) => {
    try {
      const u = new URL(v);
      return u.protocol === "http:" || u.protocol === "https:";
    } catch {
      return false;
    }
  }, "Must be a valid http(s) URL");

/**
 * Parse a pasted redirect-map textarea into a clean array.
 * Same logic as services/websites.ts.
 */
function parseRedirectMap(raw: unknown): RedirectMapEntry[] {
  if (Array.isArray(raw)) {
    return raw
      .map((e: any) => ({
        old: String(e?.old ?? "").trim(),
        expected: e?.expected ? String(e.expected).trim() : null,
      }))
      .filter((e) => e.old.length > 0);
  }
  if (typeof raw !== "string") return [];
  const out: RedirectMapEntry[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const m = trimmed.match(/^(\S.*?)\s*(?:=>|->)\s*(\S.*)$/);
    if (m) {
      out.push({ old: m[1].trim(), expected: m[2].trim() });
    } else {
      out.push({ old: trimmed, expected: null });
    }
  }
  return out;
}

export const websiteInputSchema = z.object({
  name: z.string().min(1, "Name is required").max(80),
  base_url: urlString,
  staging_url: z
    .union([urlString, z.literal("")])
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional(),
  interval_minutes: z
    .union([
      z.literal(1),
      z.literal(5),
      z.literal(10),
      z.literal(15),
      z.literal(30),
      z.literal(60),
    ])
    .default(5),
  alert_threshold: z.number().int().min(1).max(10).default(2),
  alert_email: z.string().email().nullable().optional(),
  sitemap_url: z.string().url().nullable().optional(),
  redirect_map: z
    .union([
      z.string(),
      z.array(
        z.object({
          old: z.string().min(1),
          expected: z.string().nullable().optional(),
        })
      ),
    ])
    .optional()
    .transform(parseRedirectMap),
  category_url_pattern: z
    .string()
    .max(400)
    .transform((v) => v.trim() || null)
    .nullable()
    .optional()
    .or(z.literal("").transform(() => null)),
  product_url_pattern: z
    .string()
    .max(400)
    .transform((v) => v.trim() || null)
    .nullable()
    .optional()
    .or(z.literal("").transform(() => null)),
  min_products_per_category: z.coerce
    .number()
    .int()
    .min(1)
    .max(200)
    .default(12)
    .optional(),
});

export type WebsiteInput = z.infer<typeof websiteInputSchema>;

export const websiteUpdateSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  base_url: urlString.optional(),
  staging_url: z
    .union([urlString, z.literal("")])
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional(),
  interval_minutes: z
    .union([
      z.literal(1),
      z.literal(5),
      z.literal(10),
      z.literal(15),
      z.literal(30),
      z.literal(60),
    ])
    .optional(),
  alert_threshold: z.number().int().min(1).max(10).optional(),
  alert_email: z
    .union([z.string().email(), z.literal("")])
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional(),
  sitemap_url: z
    .union([z.string().url(), z.literal("")])
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional(),
  is_active: z.boolean().optional(),
  redirect_map: z
    .union([
      z.string(),
      z.array(
        z.object({
          old: z.string().min(1),
          expected: z.string().nullable().optional(),
        })
      ),
    ])
    .transform(parseRedirectMap)
    .optional(),
  category_url_pattern: z
    .union([z.string().max(400), z.literal(""), z.null()])
    .transform((v) => (v == null || v === "" ? null : v.trim() || null))
    .optional(),
  product_url_pattern: z
    .union([z.string().max(400), z.literal(""), z.null()])
    .transform((v) => (v == null || v === "" ? null : v.trim() || null))
    .optional(),
  min_products_per_category: z.coerce
    .number()
    .int()
    .min(1)
    .max(200)
    .optional(),
  sitemap_auto_sync: z.boolean().optional(),
  sitemap_sync_interval_hours: z.coerce
    .number()
    .int()
    .min(1)
    .max(168)
    .optional(),
});

export type WebsiteUpdate = z.infer<typeof websiteUpdateSchema>;

/**
 * Auth gate — backend-aware via lib/auth.ts. Picks Supabase Auth when
 * AUTH_BACKEND is unset or "supabase", or NextAuth when "nextauth".
 */
async function requireUserId(): Promise<{ userId: string }> {
  const { requireAuthUser } = await import("@/lib/auth");
  const user = await requireAuthUser();
  return { userId: user.id };
}

// ── Read ─────────────────────────────────────────────────────────────

export async function listWebsites(): Promise<Website[]> {
  await requireUserId();
  try {
    const rows = await db
      .selectFrom("hwm_websites")
      .selectAll()
      .orderBy("created_at", "desc")
      .execute();
    return rows.map(toWebsite);
  } catch (error) {
    throw pgError(error as { code?: string; message?: string }, "listWebsites");
  }
}

export async function getWebsite(id: string): Promise<Website | null> {
  await requireUserId();
  try {
    const row = await db
      .selectFrom("hwm_websites")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirst();
    return row ? toWebsite(row) : null;
  } catch (error) {
    throw pgError(error as { code?: string; message?: string }, "getWebsite");
  }
}

/**
 * Look up a website by its `base_url`, using a normalized dedupe key
 * for comparison. Matches:
 *   * exact `base_url`
 *   * `base_url` with/without trailing slash
 *   * case-insensitive hostname
 *
 * Returns the first match or null. Used by the create + bulk-import
 * flows to skip duplicate inserts.
 */
export async function getWebsiteByBaseUrl(
  url: string
): Promise<Website | null> {
  await requireUserId();
  const key = dedupeUrlKey(url);
  if (!key) return null;
  try {
    // The list is small (<= a few hundred sites); pull and dedupe
    // in app code rather than building a normalized SQL comparison.
    // If the fleet grows past ~10k sites, switch to a computed
    // column + index.
    const rows = await db
      .selectFrom("hwm_websites")
      .selectAll()
      .execute();
    for (const row of rows) {
      if (dedupeUrlKey(row.base_url) === key) return toWebsite(row);
    }
    return null;
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "getWebsiteByBaseUrl"
    );
  }
}

// ── Write ────────────────────────────────────────────────────────────

/**
 * Insert helper that returns the inserted row. MSSQL doesn't support
 * RETURNING the way Postgres does, so we use OUTPUT INSERTED.* via
 * Kysely's `.output()`.
 */
export async function createWebsite(input: WebsiteInput): Promise<Website> {
  const parsed = websiteInputSchema.parse(input);
  const { userId } = await requireUserId();

  // The `dbo.hwm_websites` table has an AFTER UPDATE trigger
  // (`trg_websites_updated_at`). MSSQL forbids `OUTPUT` without
  // `INTO @table` on any DML against a table with enabled triggers, so
  // we can't use Kysely's `.output()` to read back the inserted row.
  // Workaround: generate the UUID client-side, INSERT without OUTPUT,
  // then read the row via getWebsite().
  const id = crypto.randomUUID();

  try {
    await db
      .insertInto("hwm_websites")
      .values({
        id: id as never, // override the NEWSEQUENTIALID() default
        user_id: userId,
        name: parsed.name,
        base_url: parsed.base_url,
        staging_url: parsed.staging_url ?? null,
        interval_minutes: parsed.interval_minutes,
        alert_threshold: parsed.alert_threshold,
        alert_email: parsed.alert_email ?? null,
        sitemap_url: parsed.sitemap_url ?? null,
        // JSON columns — stringify before inserting, the column type
        // is nvarchar(max).
        redirect_map: stringifyJson(parsed.redirect_map ?? []) as unknown as
          | string
          | null,
        category_url_pattern: parsed.category_url_pattern ?? null,
        product_url_pattern: parsed.product_url_pattern ?? null,
        min_products_per_category: parsed.min_products_per_category ?? 12,
        is_active: true,
      })
      .execute();

    const row = await getWebsite(id);
    if (!row) throw new Error(`Website ${id} not found after insert`);
    return row;
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "createWebsite"
    );
  }
}

export async function updateWebsite(
  id: string,
  patch: Partial<{
    name: string;
    base_url: string;
    staging_url: string | null;
    interval_minutes: 1 | 5 | 10 | 15 | 30 | 60;
    alert_threshold: number;
    is_active: boolean;
    alert_email: string | null;
    sitemap_url: string | null;
    last_synced_at: Date | string | null;
    redirect_map: RedirectMapEntry[];
    category_url_pattern: string | null;
    product_url_pattern: string | null;
    min_products_per_category: number;
    sitemap_auto_sync: boolean;
    sitemap_sync_interval_hours: number;
  }>
): Promise<Website> {
  await requireUserId();

  // Build the SET clause from whichever fields were passed. JSON
  // columns get stringified; everything else passes through.
  const updates: Record<string, unknown> = { ...patch };
  if (Object.prototype.hasOwnProperty.call(patch, "redirect_map")) {
    updates.redirect_map = stringifyJson(patch.redirect_map ?? []);
  }
  // Touch updated_at — the trg_websites_updated_at trigger handles
  // this server-side too, but doing it client-side is harmless and
  // makes the intent explicit.
  updates.updated_at = sql`SYSUTCDATETIME()`;

  // MSSQL forbids `OUTPUT` (without `INTO`) on any DML against a table
  // with enabled triggers — and dbo.hwm_websites has one. So we plain-
  // UPDATE without OUTPUT, check that exactly one row was affected,
  // then read back the row via getWebsite().
  try {
    const result = await db
      .updateTable("hwm_websites")
      .set(updates as never)
      .where("id", "=", id)
      .executeTakeFirst();

    if (!result || Number(result.numUpdatedRows ?? 0) === 0) {
      throw new Error(`Website ${id} not found`);
    }

    const row = await getWebsite(id);
    if (!row) throw new Error(`Website ${id} disappeared after update`);
    return row;
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "updateWebsite"
    );
  }
}

export async function deleteWebsite(id: string): Promise<void> {
  await requireUserId();
  try {
    // Two of the FKs to dbo.hwm_websites are ON DELETE NO_ACTION
    // (`monitoring_logs.website_id` and `seo_issues.website_id`), so a
    // bare DELETE on a site with any history fails with an FK
    // violation. The other dependents (routes, sitemap_diffs,
    // site_redirects, compat_builds, seo_audits) already CASCADE via
    // FK so they don't need explicit cleanup.
    //
    // We wrap in a transaction so a partial failure (e.g., the website
    // delete itself fails mid-cleanup) doesn't leave dangling logs
    // tied to a still-existing site.
    //
    // Order: dependents first (because they reference the website),
    // then the website row.
    await db.transaction().execute(async (trx) => {
      await trx
        .deleteFrom("hwm_monitoring_logs")
        .where("website_id", "=", id)
        .execute();
      await trx
        .deleteFrom("hwm_seo_issues")
        .where("website_id", "=", id)
        .execute();
      await trx.deleteFrom("hwm_websites").where("id", "=", id).execute();
    });
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "deleteWebsite"
    );
  }
}

// ── Aggregate ────────────────────────────────────────────────────────
/**
 * Reads pre-computed per-website uptime numbers from the
 * `dbo.hwm_website_uptime_stats_cache` table. The cache is refreshed by the
 * cron daemon (see lib/cronDaemon.ts :: statsTick) every ~2 min via
 * `dbo.hwm_refresh_website_uptime_stats`.
 *
 * History: this used to read from a VIEW that recomputed 24h of
 * monitoring_logs on every dashboard load. At fleet scale that crossed
 * the 60s request timeout. See db/migrations/007_uptime_stats_cache.sql
 * for the cache definition and refresh procedure.
 */
export async function getWebsiteStats(): Promise<WebsiteUptimeStats[]> {
  await requireUserId();
  try {
    const rows = await sql<WebsiteUptimeStats>`
      SELECT
        website_id, user_id, uptime_24h, avg_response_ms_24h,
        checks_24h, route_count, routes_down
      FROM dbo.hwm_website_uptime_stats_cache
    `.execute(db);
    return rows.rows;
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "getWebsiteStats"
    );
  }
}

// ── Cross-table reads (RPC equivalents) ──────────────────────────────

import type {
  AlertsTable,
  MonitoringLogsTable,
} from "@/db/schema";

export type Alert = Selectable<AlertsTable>;
export type MonitoringLog = Selectable<MonitoringLogsTable>;

/**
 * Recent alerts — site-scoped if `websiteId` provided, otherwise global.
 * The site-scoped path uses the `alerts_for_website` stored procedure
 * for consistency with the Supabase RPC; the global path uses a
 * straightforward TOP query.
 */
export async function getRecentAlerts(
  websiteId?: string,
  limit = 50
): Promise<Alert[]> {
  await requireUserId();
  try {
    if (websiteId) {
      const rows = await sql<Alert>`
        EXEC dbo.alerts_for_website @p_website_id = ${websiteId}, @p_limit = ${limit}
      `.execute(db);
      return rows.rows;
    }
    return await db
      .selectFrom("hwm_alerts")
      .selectAll()
      .orderBy("created_at", "desc")
      .offset(0)
      .fetch(limit)
      .execute();
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "getRecentAlerts"
    );
  }
}

/**
 * Recent monitoring logs for a website. Wraps the
 * `logs_for_website` stored procedure (24h default window, capped at
 * 720h). Same shape as the Supabase RPC.
 */
export async function getLogsForWebsite(
  websiteId: string,
  limit = 200,
  hours = 24
): Promise<MonitoringLog[]> {
  await requireUserId();
  try {
    const rows = await sql<MonitoringLog>`
      EXEC dbo.logs_for_website
        @p_website_id = ${websiteId},
        @p_limit = ${limit},
        @p_hours = ${hours}
    `.execute(db);
    return rows.rows;
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "logs_for_website"
    );
  }
}
