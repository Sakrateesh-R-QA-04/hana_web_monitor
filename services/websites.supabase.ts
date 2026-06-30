import { z } from "zod";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { dedupeUrlKey, normalizeUrl, pgError } from "@/lib/utils";
import type {
  Website,
  WebsiteUptimeStats,
  Alert,
  MonitoringLog,
  RedirectMapEntry,
} from "@/types/database";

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
 * Accepted per-line formats:
 *   /old-path
 *   /old-path -> /new-path
 *   /old-path => /new-path
 * Blank lines and lines starting with # are ignored.
 */
function parseRedirectMap(raw: unknown): RedirectMapEntry[] {
  if (Array.isArray(raw)) {
    // Already structured (e.g. API client posting JSON directly).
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
  /**
   * Optional staging URL. Accepts empty string (normalized to null) so the
   * form can submit a blank field without tripping URL validation.
   */
  staging_url: z
    .union([urlString, z.literal("")])
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional(),
  interval_minutes: z
    .union([z.literal(1), z.literal(5), z.literal(10), z.literal(15), z.literal(30), z.literal(60)])
    .default(5),
  alert_threshold: z.number().int().min(1).max(10).default(2),
  alert_email: z.string().email().nullable().optional(),
  sitemap_url: z.string().url().nullable().optional(),

  // Phase D — Go-Live Checklist per-website config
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

/**
 * Partial schema for PATCH /api/websites/[id] — every field is optional
 * (a PATCH may touch one field or many) but each present field is still
 * validated with the same parsers the create flow uses (URL normalisation,
 * redirect-map textarea → jsonb, etc.).
 */
export const websiteUpdateSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  base_url: urlString.optional(),
  staging_url: z
    .union([urlString, z.literal("")])
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional(),
  interval_minutes: z
    .union([z.literal(1), z.literal(5), z.literal(10), z.literal(15), z.literal(30), z.literal(60)])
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
  min_products_per_category: z.coerce.number().int().min(1).max(200).optional(),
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
 * In a page/Server Component context, redirect to /login when there's no
 * session. We use `redirect()` (which throws NEXT_REDIRECT) rather than
 * throwing a plain "Unauthorized" Error so the runtime can short-circuit
 * the render gracefully — otherwise Next 16's parallel layout/page
 * rendering surfaces the page's auth error before the layout's redirect
 * has a chance to commit.
 *
 * Callers in API route handlers should do their own auth check first
 * (see app/api/websites/route.ts) so they can return a proper JSON 401
 * instead of a 307 redirect to /login.
 */
async function requireUserId(): Promise<{
  sb: Awaited<ReturnType<typeof createClient>>;
  userId: string;
}> {
  // Backend-aware auth — Supabase or NextAuth based on AUTH_BACKEND.
  // We still need the Supabase client for the data calls in this file
  // (this is the .supabase impl after all).
  const { requireAuthUser } = await import("@/lib/auth");
  const user = await requireAuthUser();
  const sb = await createClient();
  return { sb, userId: user.id };
}

export async function listWebsites(): Promise<Website[]> {
  const { sb } = await requireUserId();
  const { data, error } = await sb
    .from("websites")
    .select("*")
    .order("created_at", { ascending: false });
  if (error) throw error;
  return data ?? [];
}

export async function getWebsite(id: string): Promise<Website | null> {
  const { sb } = await requireUserId();
  const { data, error } = await sb.from("websites").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * Look up a website by its `base_url`. See websites.mssql.ts for the
 * full semantics — uses `dedupeUrlKey` to handle trailing-slash and
 * case variations.
 */
export async function getWebsiteByBaseUrl(
  url: string
): Promise<Website | null> {
  const key = dedupeUrlKey(url);
  if (!key) return null;
  const { sb } = await requireUserId();
  const { data, error } = await sb.from("websites").select("*");
  if (error) throw error;
  for (const row of data ?? []) {
    if (dedupeUrlKey(row.base_url) === key) return row;
  }
  return null;
}

export async function createWebsite(input: WebsiteInput): Promise<Website> {
  const parsed = websiteInputSchema.parse(input);
  const { sb, userId } = await requireUserId();
  const { data, error } = await sb
    .from("websites")
    .insert({
      user_id: userId,
      name: parsed.name,
      base_url: parsed.base_url,
      staging_url: parsed.staging_url ?? null,
      interval_minutes: parsed.interval_minutes,
      alert_threshold: parsed.alert_threshold,
      alert_email: parsed.alert_email ?? null,
      sitemap_url: parsed.sitemap_url ?? null,
      redirect_map: parsed.redirect_map ?? [],
      category_url_pattern: parsed.category_url_pattern ?? null,
      product_url_pattern: parsed.product_url_pattern ?? null,
      min_products_per_category: parsed.min_products_per_category ?? 12,
      is_active: true,
    })
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

export async function updateWebsite(
  id: string,
  patch: Partial<
    Pick<
      Website,
      | "name"
      | "base_url"
      | "staging_url"
      | "interval_minutes"
      | "alert_threshold"
      | "is_active"
      | "alert_email"
      | "sitemap_url"
      | "last_synced_at"
      | "redirect_map"
      | "category_url_pattern"
      | "product_url_pattern"
      | "min_products_per_category"
      | "sitemap_auto_sync"
      | "sitemap_sync_interval_hours"
    >
  >
): Promise<Website> {
  const { sb } = await requireUserId();
  const { data, error } = await sb
    .from("websites")
    .update(patch)
    .eq("id", id)
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

export async function deleteWebsite(id: string): Promise<void> {
  const { sb } = await requireUserId();
  const { error } = await sb.from("websites").delete().eq("id", id);
  if (error) throw error;
}

export async function getWebsiteStats(): Promise<WebsiteUptimeStats[]> {
  const { sb } = await requireUserId();
  const { data, error } = await sb.from("website_uptime_stats").select("*");
  if (error) throw error;
  return data ?? [];
}

export async function getRecentAlerts(websiteId?: string, limit = 50): Promise<Alert[]> {
  const { sb } = await requireUserId();
  if (websiteId) {
    // Use SQL helper — joins routes server-side so the URL stays short
    // even when the site has hundreds of routes.
    const { data, error } = await sb.rpc("alerts_for_website", {
      p_website_id: websiteId,
      p_limit: limit,
    });
    if (error) throw pgError(error, "alerts_for_website");
    return data ?? [];
  }
  const { data, error } = await sb
    .from("alerts")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw pgError(error, "alerts");
  return data ?? [];
}

export async function getLogsForWebsite(
  websiteId: string,
  limit = 200,
  hours = 24
): Promise<MonitoringLog[]> {
  const { sb } = await requireUserId();
  // Tightened to 24h by default (migration 018) — the prior 30-day window
  // pushed past statement_timeout on multi-hundred-route sites with busy
  // logs. Pass a higher `hours` only if the caller genuinely needs deeper
  // history; values >720 (30 days) get clamped server-side.
  const { data, error } = await sb.rpc("logs_for_website", {
    p_website_id: websiteId,
    p_limit: limit,
    p_hours: hours,
  });
  if (error) throw pgError(error, "logs_for_website");
  return data ?? [];
}
