/**
 * Supabase impl of the SEO data-access helpers used by `services/seo.ts`.
 *
 * Extracted so that:
 *   1. `seo.ts` (the audit logic — 2400 LoC of rules, parsers, fetchers)
 *      stays backend-agnostic.
 *   2. The handful of DB calls can be backend-routed through the
 *      USE_MSSQL flag via the seoData.ts barrel.
 *
 * Functions here are read-mostly; the only write paths are the
 * audit-lifecycle ones (createSeoAudit / insertSeoIssues /
 * markSeoAuditDone / markSeoAuditFailed) plus their failure cleanup.
 */
import { createClient } from "@/lib/supabase/server";
import { pgError } from "@/lib/utils";
import type { SeoEnvironment, SeoIssue } from "@/types/database";

export interface SeoAuditRow {
  id: string;
  website_id: string;
  status: "running" | "done" | "failed";
  pages_scanned: number;
  score: number | null;
  summary: Record<string, unknown> | null;
  started_at: string;
  finished_at: string | null;
  error_message: string | null;
  target_environment: SeoEnvironment;
  target_url: string | null;
}

export interface SeoIssueInsert {
  audit_id: string;
  website_id: string;
  route_id: string | null;
  category: string;
  rule: string;
  severity: "fail" | "warn" | "info" | "manual" | "pass";
  title: string;
  detail: string | null;
  metadata: Record<string, unknown> | null;
}

// ── Lifecycle ────────────────────────────────────────────────────────

export async function createSeoAudit(input: {
  websiteId: string;
  environment: SeoEnvironment;
  targetUrl: string;
}): Promise<SeoAuditRow> {
  const sb = await createClient();
  const { data, error } = await sb
    .from("seo_audits")
    .insert({
      website_id: input.websiteId,
      status: "running",
      target_environment: input.environment,
      target_url: input.targetUrl,
    })
    .select("*")
    .single();
  if (error || !data) throw error ?? new Error("Failed to create audit");
  return data as SeoAuditRow;
}

export async function insertSeoIssues(
  issues: SeoIssueInsert[]
): Promise<void> {
  if (issues.length === 0) return;
  const sb = await createClient();
  const { error } = await sb.from("seo_issues").insert(issues);
  if (error) throw pgError(error, "insertSeoIssues");
}

export async function markSeoAuditDone(
  auditId: string,
  fields: {
    pages_scanned: number;
    score: number | null;
    summary: Record<string, unknown> | null;
  }
): Promise<void> {
  const sb = await createClient();
  const { error } = await sb
    .from("seo_audits")
    .update({
      status: "done",
      finished_at: new Date().toISOString(),
      pages_scanned: fields.pages_scanned,
      score: fields.score,
      summary: fields.summary,
    })
    .eq("id", auditId);
  if (error) throw pgError(error, "markSeoAuditDone");
}

export async function markSeoAuditFailed(
  auditId: string,
  errorMessage: string
): Promise<void> {
  const sb = await createClient();
  const { error } = await sb
    .from("seo_audits")
    .update({
      status: "failed",
      finished_at: new Date().toISOString(),
      error_message: errorMessage,
    })
    .eq("id", auditId);
  if (error) throw pgError(error, "markSeoAuditFailed");
}

// ── Reads ────────────────────────────────────────────────────────────

export async function getLatestAudit(
  websiteId: string
): Promise<SeoAuditRow | null> {
  const sb = await createClient();
  const { data, error } = await sb
    .from("seo_audits")
    .select("*")
    .eq("website_id", websiteId)
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw pgError(error, "getLatestAudit");
  return data as SeoAuditRow | null;
}

export async function listRecentAudits(
  websiteId: string,
  limit = 3
): Promise<SeoAuditRow[]> {
  const sb = await createClient();
  const { data, error } = await sb
    .from("seo_audits")
    .select("*")
    .eq("website_id", websiteId)
    .order("started_at", { ascending: false })
    .limit(limit);
  if (error) throw pgError(error, "listRecentAudits");
  return (data ?? []) as SeoAuditRow[];
}

export async function getAuditById(
  auditId: string
): Promise<SeoAuditRow | null> {
  const sb = await createClient();
  const { data, error } = await sb
    .from("seo_audits")
    .select("*")
    .eq("id", auditId)
    .maybeSingle();
  if (error) throw pgError(error, "getAuditById");
  return data as SeoAuditRow | null;
}

export async function getIssuesForAudit(
  auditId: string
): Promise<SeoIssue[]> {
  const sb = await createClient();
  const { data, error } = await sb
    .from("seo_issues")
    .select("*")
    .eq("audit_id", auditId)
    .order("severity", { ascending: true })
    .order("category", { ascending: true });
  if (error) throw pgError(error, "getIssuesForAudit");
  return (data ?? []) as SeoIssue[];
}

export interface SeoOverviewRow {
  website_id: string;
  website_name: string;
  base_url: string;
  // Latest done audit (may be null for sites that have never been audited).
  audit_id: string | null;
  score: number | null;
  pages_scanned: number | null;
  target_environment: "live" | "staging" | null;
  started_at: string | null;
  finished_at: string | null;
  // Issue counts on the latest audit.
  fail_count: number;
  warn_count: number;
  info_count: number;
  manual_count: number;
  pass_count: number;
  // Score from the audit immediately before this one — fuels the trend
  // arrow. Null when there's no prior audit for the site.
  previous_score: number | null;
}

/**
 * Cross-site SEO overview — one row per active website, joined to its
 * latest finished audit. Powers /dashboard/seo. Sorted by score asc
 * so the worst sites surface first; null scores (never audited) sink
 * to the bottom.
 */
export async function listSeoOverview(): Promise<SeoOverviewRow[]> {
  const sb = await createClient();

  // 1. Active websites
  const { data: sites, error: sitesErr } = await sb
    .from("websites")
    .select("id, name, base_url")
    .eq("is_active", true);
  if (sitesErr) throw pgError(sitesErr, "listSeoOverview/websites");

  if (!sites || sites.length === 0) return [];

  // 2. All done audits ordered newest-first; we'll keep the top 2 per site.
  const { data: audits, error: auditsErr } = await sb
    .from("seo_audits")
    .select(
      "id, website_id, score, pages_scanned, target_environment, started_at, finished_at, status"
    )
    .eq("status", "done")
    .order("started_at", { ascending: false });
  if (auditsErr) throw pgError(auditsErr, "listSeoOverview/audits");

  const latestByWebsite = new Map<
    string,
    { latest: (typeof audits)[number]; previous: (typeof audits)[number] | null }
  >();
  for (const a of audits ?? []) {
    const entry = latestByWebsite.get(a.website_id);
    if (!entry) {
      latestByWebsite.set(a.website_id, { latest: a, previous: null });
    } else if (!entry.previous) {
      entry.previous = a;
    }
  }

  // 3. Issue counts for the audits we care about (latest only — to keep
  //    the IN list small).
  const auditIds = Array.from(latestByWebsite.values()).map((e) => e.latest.id);
  const counts = new Map<
    string,
    { fail: number; warn: number; info: number; manual: number; pass: number }
  >();
  if (auditIds.length > 0) {
    const { data: issues, error: issuesErr } = await sb
      .from("seo_issues")
      .select("audit_id, severity")
      .in("audit_id", auditIds);
    if (issuesErr) throw pgError(issuesErr, "listSeoOverview/issues");
    for (const row of issues ?? []) {
      const c = counts.get(row.audit_id) ?? {
        fail: 0,
        warn: 0,
        info: 0,
        manual: 0,
        pass: 0,
      };
      if (row.severity in c) c[row.severity as keyof typeof c]++;
      counts.set(row.audit_id, c);
    }
  }

  // 4. Stitch — every site gets a row, even those without audits.
  const out: SeoOverviewRow[] = sites.map((w) => {
    const entry = latestByWebsite.get(w.id);
    const c = entry ? counts.get(entry.latest.id) : undefined;
    return {
      website_id: w.id,
      website_name: w.name,
      base_url: w.base_url,
      audit_id: entry?.latest.id ?? null,
      score: entry?.latest.score ?? null,
      pages_scanned: entry?.latest.pages_scanned ?? null,
      target_environment:
        (entry?.latest.target_environment as "live" | "staging" | null) ?? null,
      started_at: entry?.latest.started_at ?? null,
      finished_at: entry?.latest.finished_at ?? null,
      fail_count: c?.fail ?? 0,
      warn_count: c?.warn ?? 0,
      info_count: c?.info ?? 0,
      manual_count: c?.manual ?? 0,
      pass_count: c?.pass ?? 0,
      previous_score: entry?.previous?.score ?? null,
    };
  });

  // Sort: worst score first; never-audited sites at the very end.
  out.sort((a, b) => {
    if (a.score == null && b.score == null) {
      return a.website_name.localeCompare(b.website_name);
    }
    if (a.score == null) return 1;
    if (b.score == null) return -1;
    return a.score - b.score;
  });
  return out;
}

/**
 * Recently-finished SEO audits across all websites — powers the bell
 * dropdown / toast in the dashboard sidebar. Filters to status ∈
 * {done,failed} and `finished_at > sinceIso`.
 */
export async function listFinishedAuditsSince(
  sinceIso: string,
  limit = 20
): Promise<SeoAuditRow[]> {
  const sb = await createClient();
  const { data, error } = await sb
    .from("seo_audits")
    .select("*")
    .in("status", ["done", "failed"])
    .gt("finished_at", sinceIso)
    .order("finished_at", { ascending: false })
    .limit(limit);
  if (error) throw pgError(error, "listFinishedAuditsSince");
  return (data ?? []) as SeoAuditRow[];
}
