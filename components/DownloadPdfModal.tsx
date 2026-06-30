"use client";

import { useEffect, useState } from "react";
import { Download, FileSpreadsheet, FileText, X } from "lucide-react";
import type { SeoSeverity } from "@/types/database";

const OPTIONS: Array<{ value: SeoSeverity; label: string; hint: string }> = [
  { value: "fail", label: "Fails", hint: "Must-fix issues" },
  { value: "warn", label: "Warnings", hint: "Recommended improvements" },
  { value: "manual", label: "Manual", hint: "Items that need human review" },
  { value: "info", label: "Info", hint: "Neutral observations" },
  { value: "pass", label: "Passes", hint: "Rules the site meets" },
];

const PRESETS: Array<{ label: string; values: SeoSeverity[] }> = [
  { label: "Entire report", values: ["fail", "warn", "manual", "info", "pass"] },
  { label: "Fails only", values: ["fail"] },
  { label: "Warnings only", values: ["warn"] },
  { label: "Fails + Warnings", values: ["fail", "warn"] },
];

type Format = "pdf" | "xlsx";

/**
 * Picker for SEO report downloads — choose severities to include AND
 * the output format (PDF or XLSX). The legacy component name is kept
 * (`DownloadPdfModal`) so the SEO detail page doesn't need to update
 * its import, but the modal now handles both formats.
 */
export function DownloadPdfModal({
  websiteId,
  auditId,
}: {
  websiteId: string;
  auditId: string;
}) {
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState<Format>("pdf");
  const [selected, setSelected] = useState<Set<SeoSeverity>>(
    new Set(["fail", "warn", "manual", "info", "pass"])
  );

  // Close on Esc
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  function toggle(v: SeoSeverity) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(v)) next.delete(v);
      else next.add(v);
      return next;
    });
  }

  function applyPreset(values: SeoSeverity[]) {
    setSelected(new Set(values));
  }

  function buildHref() {
    const qs = new URLSearchParams();
    if (selected.size < OPTIONS.length) {
      qs.set("include", Array.from(selected).join(","));
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return `/api/websites/${websiteId}/seo/${auditId}/${format}${suffix}`;
  }

  function onDownload() {
    if (selected.size === 0) return;
    window.location.href = buildHref();
    setOpen(false);
  }

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-[color:var(--bg)]"
      >
        <Download size={14} /> Download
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
            aria-labelledby="download-modal-title"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2
                  id="download-modal-title"
                  className="text-lg font-semibold"
                >
                  Download report
                </h2>
                <p className="text-xs text-[color:var(--muted)] mt-0.5">
                  Choose a format and which findings to include.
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

            {/* ── Format picker ───────────────────────────────── */}
            <div className="mt-4">
              <div className="text-xs text-[color:var(--muted)] mb-1.5">
                Format
              </div>
              <div className="grid grid-cols-2 gap-2">
                <FormatButton
                  active={format === "pdf"}
                  onClick={() => setFormat("pdf")}
                  icon={<FileText size={16} />}
                  label="PDF"
                  hint="Styled, printable"
                />
                <FormatButton
                  active={format === "xlsx"}
                  onClick={() => setFormat("xlsx")}
                  icon={<FileSpreadsheet size={16} />}
                  label="Excel"
                  hint="Sortable, filterable"
                />
              </div>
            </div>

            <div className="mt-4">
              <div className="text-xs text-[color:var(--muted)] mb-1.5">
                Presets
              </div>
              <div className="flex flex-wrap gap-2">
                {PRESETS.map((p) => (
                  <button
                    key={p.label}
                    onClick={() => applyPreset(p.values)}
                    className="rounded-md border px-2.5 py-1 text-xs hover:bg-[color:var(--bg)]"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-4">
              <div className="text-xs text-[color:var(--muted)] mb-1.5">
                Include
              </div>
              <ul className="space-y-1.5">
                {OPTIONS.map((o) => {
                  const checked = selected.has(o.value);
                  return (
                    <li key={o.value}>
                      <label className="flex items-center gap-2 cursor-pointer rounded-md border px-2.5 py-2 hover:bg-[color:var(--bg)]">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggle(o.value)}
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

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                onClick={() => setOpen(false)}
                className="rounded-md border px-3 py-1.5 text-sm hover:bg-[color:var(--bg)]"
              >
                Cancel
              </button>
              <button
                onClick={onDownload}
                disabled={selected.size === 0}
                className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-3 py-1.5 text-sm text-white hover:bg-brand-700 disabled:opacity-60"
              >
                <Download size={14} /> Download {format.toUpperCase()}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function FormatButton({
  active,
  onClick,
  icon,
  label,
  hint,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  hint: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex items-center gap-2 rounded-md border px-3 py-2 text-left transition-colors ${
        active
          ? "border-brand-500 bg-brand-500/10 ring-2 ring-brand-500/30"
          : "hover:bg-[color:var(--bg)]"
      }`}
      aria-pressed={active}
    >
      <span
        className={
          active ? "text-brand-600" : "text-[color:var(--muted)]"
        }
      >
        {icon}
      </span>
      <span className="flex flex-col min-w-0">
        <span className="text-sm font-medium">{label}</span>
        <span className="text-[11px] text-[color:var(--muted)] truncate">
          {hint}
        </span>
      </span>
    </button>
  );
}
