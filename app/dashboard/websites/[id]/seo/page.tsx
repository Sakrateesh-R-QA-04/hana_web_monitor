import { notFound } from "next/navigation";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { RunSeoAuditButton } from "@/components/RunSeoAuditButton";
import { AuditPicker } from "@/components/AuditPicker";
import { SeoCategoryGroup } from "@/components/SeoCategoryGroup";
import { SeoReportFilters } from "@/components/SeoReportFilters";
import { SeoScoreHero } from "@/components/SeoScoreHero";
import { SeoCompatPanel } from "@/components/SeoCompatPanel";
import { DownloadPdfModal } from "@/components/DownloadPdfModal";
import { getWebsite } from "@/services/websites";
import { listRoutes } from "@/services/routes";
import { listRecentBuilds } from "@/services/compatData";
import { getSignedUrl } from "@/lib/storage";
import {
  getAuditById,
  getIssuesForAudit,
  listRecentAudits,
} from "@/services/seo";
import type {
  CompatBuild,
  CompatScreenshot,
  SeoIssue,
  SeoSeverity,
} from "@/types/database";

const COMPAT_BUCKET = "compat-screenshots";
const COMPAT_SIGNED_URL_TTL = 60 * 60;
/**
 * If a compat build was started within this many minutes of the displayed
 * audit, treat them as the same "run" and inline the compat results in
 * the SEO report.
 */
const COMPAT_AUDIT_WINDOW_MIN = 10;

export const dynamic = "force-dynamic";

type SearchParams = {
  audit?: string;
  sev?: string;
  cat?: string;
  q?: string;
};

export default async function SeoPage(
  props: {
    params: Promise<{ id: string }>;
    searchParams: Promise<SearchParams>;
  }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const website = await getWebsite(params.id);
  if (!website) notFound();

  // All data + storage on this page is backend-aware:
  //   • SEO via services/seo (Postgres or MSSQL)
  //   • compat builds via services/compatData
  //   • screenshot URLs via lib/storage (Supabase CDN or /api/storage/*)
  const audits = await listRecentAudits(website.id, 3);
  // Selected audit: ?audit=<id> if present and belongs to this website; else latest.
  const requested = searchParams?.audit;
  const fromRecent =
    requested ? audits.find((a) => a.id === requested) ?? null : null;
  // Users can link to an older audit that's no longer in the "last 3" window —
  // fetch it directly if the requested id wasn't in the list.
  const audit = requested
    ? fromRecent ?? (await getAuditById(requested))
    : audits[0] ?? null;

  const allIssues: SeoIssue[] = audit ? await getIssuesForAudit(audit.id) : [];

  // Apply URL-driven filters on the server before grouping.
  const sevFilter = new Set(
    (searchParams?.sev ?? "").split(",").filter(Boolean) as SeoSeverity[]
  );
  const catFilter = new Set(
    (searchParams?.cat ?? "").split(",").filter(Boolean)
  );
  const qRaw = (searchParams?.q ?? "").toLowerCase().trim();

  // Fetch route path lookup once — used for search matching too.
  // Backend-aware via services/routes (USE_MSSQL flag).
  const routes = await listRoutes(website.id);
  const routeMap = new Map<string, { id: string; path: string }>(
    routes.map((r) => [r.id, { id: r.id, path: r.path }])
  );

  const issues = allIssues.filter((i) => {
    if (sevFilter.size > 0 && !sevFilter.has(i.severity)) return false;
    if (catFilter.size > 0 && !catFilter.has(i.category)) return false;
    if (qRaw) {
      const routePath = i.route_id ? routeMap.get(i.route_id)?.path ?? "" : "";
      const hay = `${i.title} ${i.detail ?? ""} ${i.rule} ${routePath}`.toLowerCase();
      if (!hay.includes(qRaw)) return false;
    }
    return true;
  });

  // Group by category, sorted by category name. Derive the full category
  // list from allIssues so filter pills can cover categories that are
  // currently filtered out.
  const byCategory = new Map<string, SeoIssue[]>();
  for (const i of issues) {
    const arr = byCategory.get(i.category) ?? [];
    arr.push(i);
    byCategory.set(i.category, arr);
  }
  const categories = Array.from(byCategory.keys()).sort();
  const allCategories = Array.from(
    new Set(allIssues.map((i) => i.category))
  ).sort();

  const counts = (audit?.summary as Record<string, number> | null) ?? {};
  const runningNow = audit?.status === "running";

  // ─── Look up an associated compat build, if any ───────────────────────
  // We treat a compat build started within ±COMPAT_AUDIT_WINDOW_MIN of the
  // displayed audit as belonging to the same "run". Falls back to the most
  // recent build for the website when no audit is selected (e.g. a fresh
  // website with no audits yet).
  let compatBuild: (CompatBuild & {
    screenshots: Array<CompatScreenshot & { signed_url?: string | null }>;
  }) | null = null;
  if (audit) {
    const builds = await listRecentBuilds(website.id, 5);
    const auditTime = new Date(audit.started_at).getTime();
    const windowMs = COMPAT_AUDIT_WINDOW_MIN * 60_000;
    const matching = builds.find((b) => {
      const dt = Math.abs(new Date(b.started_at).getTime() - auditTime);
      return dt <= windowMs;
    });
    if (matching) {
      // Sign screenshot paths server-side so the panel can render them.
      // Backend-aware via lib/storage — STORAGE_BACKEND picks Supabase
      // CDN URLs or our /api/storage/* route with HMAC signatures.
      const screenshots = await Promise.all(
        ((matching.screenshots ?? []) as CompatScreenshot[]).map(async (s) => {
          if (!s.storage_path) return { ...s, signed_url: null };
          const url = await getSignedUrl(
            COMPAT_BUCKET,
            s.storage_path,
            COMPAT_SIGNED_URL_TTL
          );
          return { ...s, signed_url: url };
        })
      );
      compatBuild = { ...(matching as CompatBuild), screenshots };
    }
  }

  return (
    <div className="space-y-4">
      {/* Breadcrumb */}
      <div>
        <Link
          href={`/dashboard/websites/${website.id}`}
          className="inline-flex items-center gap-1 text-xs text-[color:var(--muted)] hover:underline"
        >
          <ChevronLeft size={12} /> {website.name}
        </Link>
      </div>

      {/* Title + meta + actions in a single hero card */}
      <div className="card p-4 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-2xl font-semibold truncate">
              SEO report
            </h1>
            {audit && (
              <span
                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider ${
                  audit.target_environment === "staging"
                    ? "bg-warn/10 text-warn border-warn/30"
                    : "bg-brand-500/10 text-brand-600 border-brand-500/30"
                }`}
                title={audit.target_url ?? undefined}
              >
                {audit.target_environment === "staging" ? "Staging" : "Live"}
              </span>
            )}
          </div>
          <div className="mt-1 text-sm text-[color:var(--muted)] flex flex-wrap items-center gap-x-2 gap-y-1">
            {audit ? (
              audit.status === "done" ? (
                <>
                  <span>
                    {formatDistanceToNow(new Date(audit.started_at))} ago
                  </span>
                  <span aria-hidden>·</span>
                  <span>{audit.pages_scanned} pages scanned</span>
                  {audit.target_url && (
                    <>
                      <span aria-hidden>·</span>
                      <a
                        href={audit.target_url}
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono text-xs hover:underline truncate max-w-[36ch]"
                      >
                        {audit.target_url}
                      </a>
                    </>
                  )}
                </>
              ) : audit.status === "running" ? (
                <span>Audit running in the background…</span>
              ) : (
                <span className="text-down">
                  Audit failed: {audit.error_message ?? "unknown error"}
                </span>
              )
            ) : (
              <span>No audit has been run yet.</span>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {audit && audit.status === "done" && (
            <DownloadPdfModal websiteId={website.id} auditId={audit.id} />
          )}
          <RunSeoAuditButton
            websiteId={website.id}
            runningNow={runningNow}
            hasStaging={Boolean(website.staging_url)}
          />
        </div>
      </div>

      <AuditPicker
        websiteId={website.id}
        audits={audits}
        selectedId={audit?.id ?? null}
      />

      {audit?.status === "done" && (
        <SeoScoreHero
          score={audit.score}
          counts={{
            fail: Number(counts.fail ?? 0),
            warn: Number(counts.warn ?? 0),
            pass: Number(counts.pass ?? 0),
            manual: Number(counts.manual ?? 0),
            info: Number(counts.info ?? 0),
          }}
        />
      )}

      {/* Inline compat results if a recent compat build belongs to this audit */}
      {compatBuild && (
        <SeoCompatPanel
          websiteId={website.id}
          initialBuild={compatBuild}
        />
      )}

      {!audit && (
        <div className="card p-6 text-sm">
          Click <span className="font-medium">Run SEO audit</span> to scan up
          to 50 pages of this site. The audit runs the{" "}
          <a
            href="https://docs.google.com/spreadsheets/d/1ix-7YZgr14Kb1EFPXRglJ5O92PZPe_mem3yigxJZIRM/edit"
            target="_blank"
            rel="noreferrer"
            className="text-brand-600 hover:underline"
          >
            SEO checklist
          </a>{" "}
          and records pass / warn / fail / manual for every rule.
        </div>
      )}

      {audit?.status === "running" && (
        <div className="card border-l-4 border-l-brand-500 p-3 text-sm">
          <div className="font-medium">Audit in progress</div>
          <div className="text-[color:var(--muted)] mt-1">
            This typically takes 30–90 seconds. Feel free to navigate away —
            you'll get a notification when it's ready.
          </div>
        </div>
      )}

      {audit?.status === "failed" && (
        <div className="card border-l-4 border-l-down p-4 text-sm">
          <div className="font-medium text-down">Audit failed</div>
          <div className="text-[color:var(--muted)] mt-1">
            {audit.error_message ?? "Unknown error — try again."}
          </div>
        </div>
      )}

      {audit && allIssues.length > 0 && (
        <SeoReportFilters
          categories={allCategories}
          totalShown={issues.length}
          totalAll={allIssues.length}
        />
      )}

      {categories.map((cat) => (
        <SeoCategoryGroup
          key={cat}
          category={cat}
          issues={byCategory.get(cat) ?? []}
          routeMap={routeMap}
        />
      ))}

      {audit && allIssues.length > 0 && categories.length === 0 && (
        <div className="card p-6 text-sm text-[color:var(--muted)] text-center">
          No issues match the current filters.
        </div>
      )}
    </div>
  );
}
