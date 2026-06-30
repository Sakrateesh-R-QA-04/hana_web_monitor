"use client";

import { useEffect, useState, Fragment } from "react";
import Link from "next/link";
import { format, formatDistanceToNow } from "date-fns";
import {
  CheckCircle2,
  XCircle,
  Loader2,
  Monitor,
  ExternalLink,
  ChevronDown,
  ChevronRight,
  Download,
  ChevronUp,
} from "lucide-react";
import type { CompatBuild, CompatScreenshot } from "@/types/database";
import { HanaLoader } from "@/components/HanaLoader";

type SignedScreenshot = CompatScreenshot & { signed_url?: string | null };
type SignedBuild = Omit<CompatBuild, "screenshots"> & {
  screenshots: SignedScreenshot[];
};

const POLL_INTERVAL_MS = 4000;
const TERMINAL: CompatBuild["status"][] = ["completed", "failed"];

// Thresholds for translating raw telemetry into issue severity.
const JS_FAIL_THRESHOLD = 5;
const NET_FAIL_THRESHOLD = 10;
const LOAD_WARN_MS = 5_000;
const LOAD_FAIL_MS = 8_000;

type CompatIssueSeverity = "fail" | "warn";

type CompatIssue = {
  id: string;
  severity: CompatIssueSeverity;
  category: "JavaScript" | "Network" | "Performance" | "Browser launch";
  browser: string;
  title: string;
  /** What the audit observed — usually multi-line. */
  whatFound: string | null;
  /** Where the problem happens (browser/engine). */
  whereLocation: string;
  /** Why it matters — impact on real users. */
  whyItMatters: string;
  /** Specific actionable steps to remediate. */
  howToFix: string;
};

/**
 * Translate raw per-browser telemetry into a list of actionable issues
 * with the same "What we found / Where / Why / How to fix" structure as
 * SEO issues. Stable IDs let React key them across polling updates.
 */
function extractCompatIssues(build: SignedBuild): CompatIssue[] {
  const issues: CompatIssue[] = [];
  for (const shot of build.screenshots) {
    const where = `${shot.name} (${shot.engine}${shot.device ? `, ${shot.device}` : `, ${shot.viewport}`})`;
    const sIdx = `${shot.engine}|${shot.viewport}|${shot.device ?? ""}`;

    // Capture failure entirely — site couldn't be reached at all on this engine.
    if (!shot.storage_path && shot.error) {
      issues.push({
        id: `launch:${sIdx}`,
        severity: "fail",
        category: "Browser launch",
        browser: shot.name,
        title: `${shot.name} couldn't load the site`,
        whatFound: shot.error,
        whereLocation: where,
        whyItMatters:
          "Users on this browser/device can't reach the site at all. Whatever causes the failure (TLS, navigation timeout, JS bootstrap error, redirect loop, etc.) is a launch-blocking bug.",
        howToFix:
          "Open the site in this exact browser locally to reproduce. The most common culprits are: an HTTPS / HSTS misconfiguration only this engine enforces, a service worker stuck in a bad state, a navigation redirect loop, or a cold-start API call that never resolves. The audit's recorded error message points at the failing layer.",
      });
      continue;
    }

    // JavaScript errors — pageerror events + console.error calls.
    const jsErr = shot.console_errors ?? 0;
    if (jsErr > 0) {
      const samples = (shot.console_error_samples ?? []).slice(0, 5).join("\n");
      issues.push({
        id: `js:${sIdx}`,
        severity: jsErr > JS_FAIL_THRESHOLD ? "fail" : "warn",
        category: "JavaScript",
        browser: shot.name,
        title: `${jsErr} JavaScript error${jsErr === 1 ? "" : "s"} on ${shot.name}`,
        whatFound: samples || null,
        whereLocation: where,
        whyItMatters:
          "Console errors usually mean a feature on the page is broken (form validation, cart, search, modal, third-party widget). Real users see the page render but interactions silently fail — the most common cause of low conversion that's hard to spot in QA.",
        howToFix:
          "Open the site in this browser, open DevTools → Console, and reproduce the error. Common patterns:\n• 'Cannot read properties of undefined' → check the line for an optional chain (?.) you forgot or a missing API field.\n• 'XYZ is not defined' → a script failed to load or runs out of order.\n• 'Mixed Content' → an http:// resource on an https:// page.\n• Engine-specific: WebKit doesn't support some Chrome-only DOM APIs; check `caniuse.com` for the failing call.",
      });
    }

    // Network failures — 4xx/5xx + failed requests.
    const netFail = shot.network_failures ?? 0;
    if (netFail > 0) {
      const samples = (shot.network_failure_samples ?? [])
        .slice(0, 5)
        .join("\n");
      issues.push({
        id: `net:${sIdx}`,
        severity: netFail > NET_FAIL_THRESHOLD ? "fail" : "warn",
        category: "Network",
        browser: shot.name,
        title: `${netFail} network request${netFail === 1 ? "" : "s"} failed on ${shot.name}`,
        whatFound: samples || null,
        whereLocation: where,
        whyItMatters:
          "Failed network calls mean missing images, broken third-party widgets (maps, analytics, fonts, payment), or unsuccessful API responses. Users see incomplete pages and non-functional features. Repeated 4xx on payment SDKs leaks orders.",
        howToFix:
          "Inspect each failing URL in the list:\n• 404 → the asset moved or was never uploaded; fix the link, upload the file, or add a 301 redirect.\n• 5xx → server-side error; check the upstream API/CDN logs.\n• Cancelled / failed without status → CORS, mixed-content, or cert error specific to that browser.\n• Failures on every browser → probably a third-party integration outage; failures only on one engine usually indicate a compatibility issue with that engine's request semantics.",
      });
    }

    // Slow load — only when we got a Performance API reading.
    const loadMs = shot.load_time_ms ?? 0;
    if (loadMs > LOAD_WARN_MS) {
      issues.push({
        id: `perf:${sIdx}`,
        severity: loadMs > LOAD_FAIL_MS ? "fail" : "warn",
        category: "Performance",
        browser: shot.name,
        title: `${shot.name} loaded in ${(loadMs / 1000).toFixed(1)}s`,
        whatFound: `loadEventEnd − navigationStart = ${loadMs}ms`,
        whereLocation: where,
        whyItMatters:
          "Pages that take longer than 3 seconds to load lose roughly 50% of mobile users (per Google's mobile data). Above 5 seconds is universally considered broken — users assume the page is dead, hit back, and never return.",
        howToFix:
          "Run the live site through Lighthouse / PageSpeed Insights for actionable specifics. The biggest wins for florist sites typically are:\n• Serve product images via Cloudinary with auto-format conversion (.webp / .avif) and responsive resizing.\n• Defer non-critical JS (carousels, chat widgets) until first user interaction.\n• Eliminate render-blocking CSS (inline critical CSS, defer the rest).\n• Enable Brotli/gzip on text assets at the CDN.",
      });
    }
  }
  return issues;
}

const SEV_STYLES: Record<
  CompatIssueSeverity,
  { pill: string; row: string; icon: React.ReactNode }
> = {
  fail: {
    pill: "bg-down/10 text-down border-down/30",
    row: "bg-down/5",
    icon: <XCircle size={12} />,
  },
  warn: {
    pill: "bg-warn/10 text-warn border-warn/30",
    row: "",
    icon: <XCircle size={12} />,
  },
};

const CATEGORY_DESC: Record<CompatIssue["category"], string> = {
  "Browser launch": "Page failed to load in this browser",
  JavaScript: "Console / pageerror events captured during load",
  Network: "HTTP responses ≥400 or failed requests",
  Performance: "Page load time above the warn threshold",
};

export function SeoCompatPanel({
  websiteId,
  initialBuild,
}: {
  websiteId: string;
  initialBuild: SignedBuild;
}) {
  const [build, setBuild] = useState<SignedBuild>(initialBuild);
  // Collapse state — defaults to expanded when there are issues, collapsed
  // when everything's clean. User toggles override the default.
  const [collapsed, setCollapsed] = useState<boolean | null>(null);

  // Poll while queued/running.
  useEffect(() => {
    if (TERMINAL.includes(build.status)) return;
    const t = setInterval(async () => {
      try {
        const res = await fetch(
          `/api/websites/${websiteId}/compat/${build.id}`,
          { cache: "no-store" }
        );
        if (!res.ok) return;
        const body = await res.json();
        if (body?.build) setBuild(body.build);
      } catch {
        /* ignore — try again next tick */
      }
    }, POLL_INTERVAL_MS);
    return () => clearInterval(t);
  }, [build.status, build.id, websiteId]);

  const total = build.browsers.length;
  const captured = build.screenshots.filter((s) => s.storage_path).length;
  const issues = TERMINAL.includes(build.status) ? extractCompatIssues(build) : [];
  const failCount = issues.filter((i) => i.severity === "fail").length;
  const warnCount = issues.filter((i) => i.severity === "warn").length;

  // Default open when there's something to look at; default closed when
  // build is queued/running (so the polling spinner doesn't dominate the
  // SEO page) or when there are zero issues. User toggle wins after that.
  const defaultCollapsed =
    !TERMINAL.includes(build.status) || issues.length === 0;
  const isCollapsed = collapsed ?? defaultCollapsed;

  // Aggregate telemetry for the status line.
  const totalJsErrors = build.screenshots.reduce(
    (a, s) => a + (s.console_errors ?? 0),
    0
  );
  const totalNetFails = build.screenshots.reduce(
    (a, s) => a + (s.network_failures ?? 0),
    0
  );
  const loadTimes = build.screenshots
    .map((s) => s.load_time_ms)
    .filter((v): v is number => v != null && v > 0);
  const avgLoadMs =
    loadTimes.length === 0
      ? null
      : Math.round(loadTimes.reduce((a, b) => a + b, 0) / loadTimes.length);

  return (
    <div className="card overflow-hidden">
      {/* ── Compact status header ────────────────────────────────────── */}
      <button
        type="button"
        onClick={() => setCollapsed(!isCollapsed)}
        aria-expanded={!isCollapsed}
        className="w-full px-4 py-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-left hover:bg-[color:var(--bg)]/50 transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0">
          {isCollapsed ? (
            <ChevronRight size={14} className="text-[color:var(--muted)]" />
          ) : (
            <ChevronDown size={14} className="text-[color:var(--muted)]" />
          )}
          <Monitor size={16} className="text-[color:var(--muted)] shrink-0" />
          <span className="text-sm font-semibold">Compatibility check</span>
          <StatusBadge status={build.status} />
          <span className="text-xs text-[color:var(--muted)]">
            · {captured}/{total} browsers
          </span>
          {TERMINAL.includes(build.status) && issues.length > 0 && (
            <span className="text-xs">
              {failCount > 0 && (
                <span className="text-down font-medium">
                  {failCount} fail
                </span>
              )}
              {failCount > 0 && warnCount > 0 && (
                <span className="text-[color:var(--muted)]"> · </span>
              )}
              {warnCount > 0 && (
                <span className="text-warn font-medium">
                  {warnCount} warn
                </span>
              )}
            </span>
          )}
          {TERMINAL.includes(build.status) && issues.length === 0 && captured > 0 && (
            <span className="inline-flex items-center gap-1 text-xs text-up">
              <CheckCircle2 size={11} />
              All clear
            </span>
          )}
        </div>
        <div
          className="flex items-center gap-3"
          onClick={(e) => e.stopPropagation()}
        >
          {TERMINAL.includes(build.status) && (
            <div className="text-xs text-[color:var(--muted)] hidden sm:flex items-center gap-2">
              {avgLoadMs != null && (
                <span title="Average page load time across captured browsers">
                  ⏱ {(avgLoadMs / 1000).toFixed(2)}s avg
                </span>
              )}
              {totalJsErrors > 0 && (
                <span className="text-down" title="Total JavaScript errors">
                  ⚠ {totalJsErrors} JS
                </span>
              )}
              {totalNetFails > 0 && (
                <span className="text-warn" title="Total network failures">
                  ✕ {totalNetFails} net
                </span>
              )}
            </div>
          )}
          {build.status === "completed" && (
            <a
              href={`/api/websites/${websiteId}/compat/${build.id}/pdf`}
              className="inline-flex items-center gap-1 text-xs rounded-md border px-2 py-1 hover:bg-[color:var(--bg)]"
              title="Download compatibility report (PDF)"
              onClick={(e) => e.stopPropagation()}
            >
              <Download size={11} /> Download
            </a>
          )}
          <Link
            href={`/dashboard/websites/${websiteId}/compat?build=${build.id}`}
            className="inline-flex items-center gap-1 text-xs text-brand-600 hover:underline"
            onClick={(e) => e.stopPropagation()}
          >
            View full report <ExternalLink size={11} />
          </Link>
        </div>
      </button>

      {/* ── Body: queued / running / results — only when expanded ─────── */}
      {!isCollapsed &&
        (build.status === "queued" || build.status === "running" ? (
        <div className="px-4 py-6 grid place-items-center">
          <HanaLoader
            size={26}
            label={
              build.status === "queued"
                ? "Waiting for worker to pick up the build…"
                : "Capturing screenshots…"
            }
          />
        </div>
      ) : build.status === "failed" && captured === 0 ? (
        <div className="px-4 py-3 text-sm text-down">
          {build.error_message ?? "All browsers failed to load the site."}
        </div>
      ) : issues.length === 0 ? (
        <div className="px-4 py-3 text-sm flex items-center gap-2 text-up">
          <CheckCircle2 size={14} />
          <span>
            No JS errors, network failures, or slow loads detected across the{" "}
            {captured} captured browser{captured === 1 ? "" : "s"}.
            {build.finished_at && (
              <span className="text-[color:var(--muted)] font-normal">
                {" "}
                Finished{" "}
                {format(new Date(build.finished_at), "MMM d, HH:mm")}
              </span>
            )}
          </span>
        </div>
      ) : (
        <div>
          <div className="px-4 py-2 border-b text-xs text-[color:var(--muted)] flex items-center gap-3">
            <span>
              <span className="font-semibold text-[color:var(--fg)]">
                {issues.length}
              </span>{" "}
              compatibility issue{issues.length === 1 ? "" : "s"} found
            </span>
            {failCount > 0 && (
              <span className="text-down">{failCount} fail</span>
            )}
            {warnCount > 0 && (
              <span className="text-warn">{warnCount} warn</span>
            )}
            {build.finished_at && (
              <span className="ml-auto">
                {formatDistanceToNow(new Date(build.finished_at))} ago
              </span>
            )}
          </div>
          <table className="w-full text-sm">
            <thead className="text-xs text-[color:var(--muted)]">
              <tr className="text-left">
                <th className="px-3 py-2 font-medium w-24">Severity</th>
                <th className="px-3 py-2 font-medium">Issue</th>
                <th className="px-3 py-2 font-medium">Where</th>
                <th className="px-3 py-2 font-medium">What we found</th>
              </tr>
            </thead>
            <tbody>
              {issues.map((iss) => (
                <CompatIssueRow key={iss.id} issue={iss} />
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}

function CompatIssueRow({ issue }: { issue: CompatIssue }) {
  const [open, setOpen] = useState(false);
  const sev = SEV_STYLES[issue.severity];
  return (
    <Fragment>
      <tr
        className={`border-t cursor-pointer hover:bg-[color:var(--bg)]/60 ${sev.row}`}
        onClick={() => setOpen((v) => !v)}
      >
        <td className="px-3 py-2 align-top">
          <div className="flex items-center gap-1">
            {open ? (
              <ChevronDown size={12} className="text-[color:var(--muted)]" />
            ) : (
              <ChevronRight size={12} className="text-[color:var(--muted)]" />
            )}
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${sev.pill}`}
            >
              {sev.icon}
              {issue.severity === "fail" ? "Fail" : "Warn"}
            </span>
          </div>
        </td>
        <td className="px-3 py-2 align-top">{issue.title}</td>
        <td className="px-3 py-2 font-mono text-xs text-[color:var(--muted)] align-top whitespace-nowrap">
          {issue.browser}
        </td>
        <td className="px-3 py-2 text-[color:var(--muted)] align-top break-words max-w-[28rem]">
          <span className="line-clamp-2">
            {(issue.whatFound ?? "").split("\n")[0] ||
              CATEGORY_DESC[issue.category]}
          </span>
        </td>
      </tr>
      {open && (
        <tr className="border-t bg-[color:var(--bg)]/20">
          <td colSpan={4} className="p-0">
            <CompatIssueDetails issue={issue} />
          </td>
        </tr>
      )}
    </Fragment>
  );
}

function CompatIssueDetails({ issue }: { issue: CompatIssue }) {
  return (
    <div className="px-6 py-3 border-l-2 border-[color:var(--border)] bg-[color:var(--bg)]/40 grid gap-2 md:grid-cols-2">
      {issue.whatFound && (
        <DetailField
          label="What we found"
          value={issue.whatFound}
          mono
          accent="fail"
        />
      )}
      <DetailField label="Where" value={issue.whereLocation} mono />
      <DetailField
        label="How to fix"
        value={issue.howToFix}
        accent="brand"
      />
      <DetailField label="Why this matters" value={issue.whyItMatters} />
    </div>
  );
}

function DetailField({
  label,
  value,
  mono = false,
  accent,
}: {
  label: string;
  value: string;
  mono?: boolean;
  accent?: "fail" | "brand" | "muted";
}) {
  const accentClass =
    accent === "fail"
      ? "text-down"
      : accent === "brand"
        ? "text-brand-600"
        : "text-[color:var(--muted)]";
  return (
    <div className="flex flex-col gap-0.5 py-1">
      <span
        className={`text-[10px] font-semibold uppercase tracking-wider ${accentClass}`}
      >
        {label}
      </span>
      <span
        className={`text-xs whitespace-pre-wrap break-words ${
          mono ? "font-mono" : ""
        }`}
      >
        {value}
      </span>
    </div>
  );
}

function StatusBadge({ status }: { status: CompatBuild["status"] }) {
  if (status === "completed")
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-up/30 bg-up/10 text-up px-2 py-0.5 text-[11px] font-medium">
        <CheckCircle2 size={11} /> Completed
      </span>
    );
  if (status === "failed")
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-down/30 bg-down/10 text-down px-2 py-0.5 text-[11px] font-medium">
        <XCircle size={11} /> Failed
      </span>
    );
  if (status === "running")
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-brand-500/30 bg-brand-500/10 text-brand-600 px-2 py-0.5 text-[11px] font-medium">
        <Loader2 size={11} className="animate-spin" /> Running
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1 rounded-full border bg-[color:var(--bg)] text-[color:var(--muted)] px-2 py-0.5 text-[11px] font-medium">
      Queued
    </span>
  );
}
