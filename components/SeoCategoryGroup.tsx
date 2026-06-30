"use client";

import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { SeoIssue, SeoIssueMetadata, SeoSeverity } from "@/types/database";

const severityOrder: Record<SeoSeverity, number> = {
  fail: 0,
  warn: 1,
  manual: 2,
  info: 3,
  pass: 4,
};

const severityStyle: Record<SeoSeverity, string> = {
  fail: "bg-down/10 text-down border-down/30",
  warn: "bg-warn/10 text-warn border-warn/30",
  manual: "bg-brand-500/10 text-brand-600 border-brand-500/30",
  info: "bg-gray-500/10 text-gray-500 border-gray-500/30",
  pass: "bg-up/10 text-up border-up/30",
};

const severityLabel: Record<SeoSeverity, string> = {
  fail: "Fail",
  warn: "Warn",
  manual: "Manual",
  info: "Info",
  pass: "Pass",
};

type RouteLookup = Map<string, { path: string }>;

function hasActionableMetadata(m: SeoIssueMetadata | null | undefined): boolean {
  if (!m) return false;
  return Boolean(
    m.current_value ||
      m.expected_value ||
      m.location ||
      m.evidence ||
      m.fix ||
      m.why ||
      m.reference_url
  );
}

function MetaRow({
  label,
  value,
  mono = false,
  accent,
}: {
  label: string;
  value: string;
  mono?: boolean;
  accent?: "fail" | "pass" | "brand" | "muted";
}) {
  const accentClass =
    accent === "fail"
      ? "text-down"
      : accent === "pass"
        ? "text-up"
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

function IssueDetailPanel({
  issue,
  routePath,
}: {
  issue: SeoIssue;
  routePath: string | null;
}) {
  const m = issue.metadata ?? {};
  return (
    <div className="px-6 py-3 border-l-2 border-[color:var(--border)] bg-[color:var(--bg)]/40 grid gap-2 md:grid-cols-2">
      {issue.detail && <MetaRow label="Summary" value={issue.detail} />}
      {m.current_value && (
        <MetaRow label="What we found" value={m.current_value} accent="fail" />
      )}
      {m.expected_value && (
        <MetaRow
          label="What it should be"
          value={m.expected_value}
          accent="pass"
        />
      )}
      {m.location && (
        <MetaRow label="Where" value={m.location} mono />
      )}
      {m.evidence && (
        <MetaRow label="Evidence" value={m.evidence} mono />
      )}
      {m.fix && <MetaRow label="How to fix" value={m.fix} accent="brand" />}
      {m.why && <MetaRow label="Why this matters" value={m.why} />}
      {m.reference_url && (
        <div className="flex flex-col gap-0.5 py-1 md:col-span-2">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-[color:var(--muted)]">
            Reference
          </span>
          <a
            href={m.reference_url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs font-mono text-brand-600 hover:underline break-all"
          >
            {m.reference_url}
          </a>
        </div>
      )}
      {routePath && (
        <div className="flex flex-col gap-0.5 py-1 md:col-span-2">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-[color:var(--muted)]">
            Route
          </span>
          <span className="text-xs font-mono">{routePath}</span>
        </div>
      )}
    </div>
  );
}

function IssueRow({
  issue,
  routePath,
}: {
  issue: SeoIssue;
  routePath: string | null;
}) {
  const expandable = hasActionableMetadata(issue.metadata) || Boolean(issue.detail);
  const [open, setOpen] = useState(false);

  return (
    <>
      <tr
        className={`border-t ${issue.severity === "fail" ? "bg-down/5" : ""} ${
          expandable ? "cursor-pointer hover:bg-[color:var(--bg)]/60" : ""
        }`}
        onClick={() => expandable && setOpen((v) => !v)}
      >
        <td className="px-3 py-2 align-top">
          <div className="flex items-center gap-1">
            {expandable ? (
              open ? (
                <ChevronDown size={12} className="text-[color:var(--muted)]" />
              ) : (
                <ChevronRight size={12} className="text-[color:var(--muted)]" />
              )
            ) : (
              <span className="inline-block w-3" />
            )}
            <span
              className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${severityStyle[issue.severity]}`}
            >
              {severityLabel[issue.severity]}
            </span>
          </div>
        </td>
        <td className="px-3 py-2 align-top">{issue.title}</td>
        <td className="px-3 py-2 font-mono text-xs text-[color:var(--muted)] align-top">
          {routePath ?? (issue.route_id ? "—" : "(site-level)")}
        </td>
        <td className="px-3 py-2 text-[color:var(--muted)] break-all align-top">
          {issue.metadata?.current_value ?? issue.detail ?? ""}
        </td>
      </tr>
      {open && expandable && (
        <tr className="border-t bg-[color:var(--bg)]/20">
          <td colSpan={4} className="p-0">
            <IssueDetailPanel issue={issue} routePath={routePath} />
          </td>
        </tr>
      )}
    </>
  );
}

/**
 * Collapsible category panel with per-severity counts in the header.
 * Defaults open when any fail/warn exists; collapsed otherwise.
 * Each issue row is click-to-expand and shows structured SEO-engineer
 * guidance: what's wrong, where, what it should be, how to fix, and why.
 */
export function SeoCategoryGroup({
  category,
  issues,
  routeMap,
}: {
  category: string;
  issues: SeoIssue[];
  routeMap: RouteLookup;
}) {
  const counts: Record<SeoSeverity, number> = {
    fail: 0,
    warn: 0,
    manual: 0,
    info: 0,
    pass: 0,
  };
  for (const i of issues) counts[i.severity]++;

  const hasAttention = counts.fail > 0 || counts.warn > 0;
  const [open, setOpen] = useState(hasAttention);

  const sorted = [...issues].sort(
    (a, b) => severityOrder[a.severity] - severityOrder[b.severity]
  );

  return (
    <div className="card">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-[color:var(--bg)] rounded-t-xl"
      >
        {open ? (
          <ChevronDown size={14} className="text-[color:var(--muted)]" />
        ) : (
          <ChevronRight size={14} className="text-[color:var(--muted)]" />
        )}
        <span className="font-medium text-sm">{category}</span>
        <span className="ml-auto flex items-center gap-1 text-xs">
          {(["fail", "warn", "manual", "info", "pass"] as SeoSeverity[]).map((sev) =>
            counts[sev] > 0 ? (
              <span
                key={sev}
                className={`rounded-full border px-1.5 py-0.5 font-medium ${severityStyle[sev]}`}
              >
                {counts[sev]} {severityLabel[sev]}
              </span>
            ) : null
          )}
        </span>
      </button>

      {open && (
        <div className="overflow-x-auto border-t">
          <table className="w-full text-sm">
            <thead className="text-xs text-[color:var(--muted)]">
              <tr className="text-left">
                <th className="px-3 py-2 font-medium w-28">Severity</th>
                <th className="px-3 py-2 font-medium">Rule</th>
                <th className="px-3 py-2 font-medium">Route</th>
                <th className="px-3 py-2 font-medium">What we found</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((i) => {
                const route = i.route_id ? routeMap.get(i.route_id) : null;
                const routePath = route ? route.path : null;
                return (
                  <IssueRow key={i.id} issue={i} routePath={routePath} />
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
