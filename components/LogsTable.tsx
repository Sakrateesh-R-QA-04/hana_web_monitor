"use client";

import { useState, Fragment } from "react";
import { format } from "date-fns";
import {
  ChevronRight,
  ChevronDown,
  AlertCircle,
  AlertTriangle,
  Info,
  Wrench,
  Lightbulb,
} from "lucide-react";
import { StatusBadge } from "./StatusBadge";
import { formatMs, cn } from "@/lib/utils";
import { diagnoseLog, type LogDiagnosis } from "@/lib/log-diagnosis";
import type { MonitoringLog } from "@/types/database";

export type LogRow = MonitoringLog & {
  website_name?: string;
  route_path?: string;
};

/**
 * Interactive logs table. DOWN rows (and soft-404 UP rows) are
 * clickable — clicking expands an inline panel below the row with:
 *
 *   • What the failure means in plain language
 *   • Possible causes
 *   • Concrete suggested fixes
 *
 * The diagnosis is computed client-side from the row's
 * status_code / error_message / error_source via lib/log-diagnosis.
 * Pure-function — no network calls, no extra page load.
 *
 * Non-DOWN rows are inert (cursor unchanged, no expansion). Clicking
 * the chevron region is equivalent to clicking the row.
 */
export function LogsTable({ logs }: { logs: LogRow[] }) {
  const [expanded, setExpanded] = useState<Set<number>>(new Set());

  function toggle(id: number) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div className="card overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-xs text-[color:var(--muted)]">
          <tr className="text-left">
            <th className="px-2 py-2 w-6" aria-label="expand"></th>
            <th className="px-3 py-2 font-medium">Time</th>
            <th className="px-3 py-2 font-medium">Site</th>
            <th className="px-3 py-2 font-medium">Route</th>
            <th className="px-3 py-2 font-medium">Status</th>
            <th className="px-3 py-2 font-medium">HTTP</th>
            <th className="px-3 py-2 font-medium">Response</th>
            <th className="px-3 py-2 font-medium">Error</th>
          </tr>
        </thead>
        <tbody>
          {logs.map((l) => {
            const diagnosis = diagnoseLog(l);
            const isExpandable = diagnosis !== null;
            const isOpen = expanded.has(l.id);
            return (
              <Fragment key={l.id}>
                <tr
                  className={cn(
                    "border-t",
                    l.status === "DOWN" && "bg-down/5",
                    isExpandable && "cursor-pointer hover:bg-down/10",
                    isOpen && "bg-down/10"
                  )}
                  onClick={isExpandable ? () => toggle(l.id) : undefined}
                  title={isExpandable ? "Click to see diagnosis" : undefined}
                >
                  <td className="px-2 py-2 text-[color:var(--muted)] align-middle">
                    {isExpandable ? (
                      isOpen ? (
                        <ChevronDown size={14} aria-hidden />
                      ) : (
                        <ChevronRight size={14} aria-hidden />
                      )
                    ) : null}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {format(new Date(l.checked_at), "MMM d, HH:mm:ss")}
                  </td>
                  <td className="px-3 py-2">{l.website_name ?? "—"}</td>
                  <td className="px-3 py-2 font-mono text-xs text-[color:var(--muted)] truncate max-w-[240px]">
                    {l.route_path}
                  </td>
                  <td className="px-3 py-2">
                    <StatusBadge status={l.status} size="sm" />
                  </td>
                  <td className="px-3 py-2">{l.status_code ?? "—"}</td>
                  <td className="px-3 py-2">{formatMs(l.response_ms)}</td>
                  <td className="px-3 py-2 text-down truncate max-w-[280px]">
                    {l.error_message ?? ""}
                  </td>
                </tr>
                {isOpen && diagnosis && (
                  <tr className="border-t bg-[color:var(--bg)]">
                    <td colSpan={8} className="px-4 py-4">
                      <LogDetailPanel log={l} diagnosis={diagnosis} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
          {logs.length === 0 && (
            <tr>
              <td
                colSpan={8}
                className="px-3 py-10 text-center text-[color:var(--muted)]"
              >
                No logs match the current filters.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/**
 * The diagnosis panel rendered inside the expanded row. Pure
 * presentational — receives a pre-computed LogDiagnosis from the
 * parent and arranges it into three sections.
 */
function LogDetailPanel({
  log,
  diagnosis,
}: {
  log: LogRow;
  diagnosis: LogDiagnosis;
}) {
  const SeverityIcon =
    diagnosis.severity === "critical"
      ? AlertCircle
      : diagnosis.severity === "warning"
        ? AlertTriangle
        : Info;
  const severityClass =
    diagnosis.severity === "critical"
      ? "text-down"
      : diagnosis.severity === "warning"
        ? "text-warn"
        : "text-[color:var(--muted)]";

  return (
    <div className="space-y-3 text-sm">
      {/* Headline */}
      <div className="flex items-start gap-2">
        <SeverityIcon
          size={18}
          className={cn("shrink-0 mt-0.5", severityClass)}
          aria-hidden
        />
        <div>
          <div className="font-semibold">{diagnosis.title}</div>
          <div className="text-[color:var(--muted)] mt-1 leading-relaxed">
            {diagnosis.whatItMeans}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {/* Possible causes */}
        <div className="rounded-md border p-3">
          <div className="flex items-center gap-1.5 mb-2">
            <Lightbulb size={13} className="text-warn" />
            <span className="text-xs font-medium uppercase tracking-wide text-[color:var(--muted)]">
              Possible causes
            </span>
          </div>
          <ul className="space-y-1 text-xs">
            {diagnosis.possibleIssues.map((p, i) => (
              <li key={i} className="flex gap-1.5">
                <span className="text-[color:var(--muted)] shrink-0">·</span>
                <span>{p}</span>
              </li>
            ))}
          </ul>
        </div>

        {/* Suggested fixes */}
        <div className="rounded-md border p-3">
          <div className="flex items-center gap-1.5 mb-2">
            <Wrench size={13} className="text-up" />
            <span className="text-xs font-medium uppercase tracking-wide text-[color:var(--muted)]">
              Suggested fixes
            </span>
          </div>
          <ul className="space-y-1 text-xs">
            {diagnosis.suggestedFixes.map((p, i) => (
              <li key={i} className="flex gap-1.5">
                <span className="text-up shrink-0">→</span>
                <span>{p}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      {/* Raw probe data — for ops people who want the underlying signals */}
      <div className="rounded-md bg-[color:var(--bg)] p-2 text-[11px] text-[color:var(--muted)] font-mono">
        raw: {log.error_message ?? "(no error message)"}
        {" · "}source: {log.error_source ?? "(none)"}
        {log.status_code != null ? ` · code: ${log.status_code}` : ""}
        {log.response_ms != null ? ` · ${log.response_ms}ms` : ""}
      </div>
    </div>
  );
}
