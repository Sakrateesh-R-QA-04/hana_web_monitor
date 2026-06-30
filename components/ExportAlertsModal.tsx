"use client";

import { useEffect, useState } from "react";
import { Download, X, FileText, FileSpreadsheet } from "lucide-react";
import type { AlertType } from "@/types/database";

type Range = "24h" | "7d" | "30d" | "all";
type Format = "pdf" | "csv";

const TYPE_OPTIONS: Array<{ value: AlertType; label: string; hint: string }> = [
  { value: "DOWN", label: "Down", hint: "Incidents when a route went offline" },
  {
    value: "RECOVERED",
    label: "Recovered",
    hint: "Restorations when a route came back online",
  },
];

const RANGE_OPTIONS: Array<{ value: Range; label: string }> = [
  { value: "24h", label: "Last 24 hours" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "all", label: "All time" },
];

const PRESETS: Array<{
  label: string;
  types: AlertType[];
  range: Range;
}> = [
  { label: "All alerts · 7 days", types: ["DOWN", "RECOVERED"], range: "7d" },
  { label: "Downs only · 24 hours", types: ["DOWN"], range: "24h" },
  { label: "Downs only · 7 days", types: ["DOWN"], range: "7d" },
  { label: "Downs only · 30 days", types: ["DOWN"], range: "30d" },
];

/**
 * Modal that lets the user pick what to include in the alerts export:
 *  - which types (DOWN / RECOVERED)
 *  - time range (24h / 7d / 30d / all)
 *  - format (PDF or CSV)
 *
 * Matches the look & behaviour of `DownloadPdfModal` used in SEO reports.
 */
export function ExportAlertsModal({
  websiteId,
}: {
  /** Restrict export to one website; omit for all sites. */
  websiteId?: string;
}) {
  const [open, setOpen] = useState(false);
  const [types, setTypes] = useState<Set<AlertType>>(
    new Set<AlertType>(["DOWN", "RECOVERED"])
  );
  const [range, setRange] = useState<Range>("7d");
  const [format, setFormat] = useState<Format>("pdf");

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  function toggleType(v: AlertType) {
    setTypes((prev) => {
      const next = new Set(prev);
      if (next.has(v)) next.delete(v);
      else next.add(v);
      return next;
    });
  }

  function applyPreset(p: (typeof PRESETS)[number]) {
    setTypes(new Set(p.types));
    setRange(p.range);
  }

  function buildHref(): string {
    const qs = new URLSearchParams();
    if (types.size > 0 && types.size < TYPE_OPTIONS.length) {
      qs.set("types", Array.from(types).join(","));
    } else if (types.size === 0) {
      // nothing selected — still send a stub so API returns empty
      qs.set("types", "DOWN,RECOVERED");
    }
    qs.set("range", range);
    qs.set("format", format);
    if (websiteId) qs.set("website_id", websiteId);
    return `/api/alerts/export?${qs.toString()}`;
  }

  function onExport() {
    if (types.size === 0) return;
    window.location.href = buildHref();
    setOpen(false);
  }

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-[color:var(--bg)]"
      >
        <Download size={14} /> Export alerts
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4 text-left"
          onClick={() => setOpen(false)}
        >
          <div
            className="card w-full max-w-md p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="alerts-export-title"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2
                  id="alerts-export-title"
                  className="text-lg font-semibold"
                >
                  Export alerts
                </h2>
                <p className="text-xs text-[color:var(--muted)] mt-0.5">
                  Pick what to include and choose a file format.
                </p>
              </div>
              <button
                onClick={() => setOpen(false)}
                aria-label="Close"
                className="h-7 w-7 grid place-items-center rounded-md border hover:bg-[color:var(--bg)]"
              >
                <X size={14} />
              </button>
            </div>

            {/* Presets */}
            <div className="mt-4">
              <div className="text-xs text-[color:var(--muted)] mb-1.5">
                Presets
              </div>
              <div className="flex flex-wrap gap-2">
                {PRESETS.map((p) => (
                  <button
                    key={p.label}
                    onClick={() => applyPreset(p)}
                    className="rounded-md border px-2.5 py-1 text-xs hover:bg-[color:var(--bg)]"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Types */}
            <div className="mt-4">
              <div className="text-xs text-[color:var(--muted)] mb-1.5">
                Include types
              </div>
              <ul className="space-y-1.5">
                {TYPE_OPTIONS.map((o) => {
                  const checked = types.has(o.value);
                  return (
                    <li key={o.value}>
                      <label className="flex items-center gap-2 cursor-pointer rounded-md border px-2.5 py-2 hover:bg-[color:var(--bg)]">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleType(o.value)}
                          className="accent-brand-600"
                        />
                        <span className="font-medium text-sm">{o.label}</span>
                        <span className="text-xs text-[color:var(--muted)]">
                          {o.hint}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </div>

            {/* Time range */}
            <div className="mt-4">
              <div className="text-xs text-[color:var(--muted)] mb-1.5">
                Time range
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {RANGE_OPTIONS.map((r) => (
                  <button
                    key={r.value}
                    onClick={() => setRange(r.value)}
                    className={`rounded-md border px-2.5 py-1.5 text-sm text-left hover:bg-[color:var(--bg)] ${
                      range === r.value
                        ? "border-brand-600 bg-brand-500/10 text-brand-600 font-medium"
                        : ""
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Format */}
            <div className="mt-4">
              <div className="text-xs text-[color:var(--muted)] mb-1.5">
                Format
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  onClick={() => setFormat("pdf")}
                  className={`inline-flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm hover:bg-[color:var(--bg)] ${
                    format === "pdf"
                      ? "border-brand-600 bg-brand-500/10 text-brand-600 font-medium"
                      : ""
                  }`}
                >
                  <FileText size={14} /> PDF report
                </button>
                <button
                  onClick={() => setFormat("csv")}
                  className={`inline-flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm hover:bg-[color:var(--bg)] ${
                    format === "csv"
                      ? "border-brand-600 bg-brand-500/10 text-brand-600 font-medium"
                      : ""
                  }`}
                >
                  <FileSpreadsheet size={14} /> CSV data
                </button>
              </div>
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                onClick={() => setOpen(false)}
                className="rounded-md border px-3 py-1.5 text-sm hover:bg-[color:var(--bg)]"
              >
                Cancel
              </button>
              <button
                onClick={onExport}
                disabled={types.size === 0}
                className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-3 py-1.5 text-sm text-white hover:bg-brand-700 disabled:opacity-60"
              >
                <Download size={14} /> Export
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
