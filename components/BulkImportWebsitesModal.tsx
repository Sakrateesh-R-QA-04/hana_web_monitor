"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileUp,
  Loader2,
  SkipForward,
  Upload,
  X,
} from "lucide-react";

/**
 * Bulk import modal for the Websites page.
 *
 * Flow:
 *   1. User clicks "Bulk import" → modal opens.
 *   2. They optionally download the template via the "Download template"
 *      link (anchored at /api/websites/bulk-template).
 *   3. They drop or pick a .xlsx file. The file is uploaded to
 *      /api/websites/bulk-import via multipart/form-data.
 *   4. The server parses the workbook, calls `createWebsite` per row,
 *      and returns a per-row outcome list.
 *   5. We render a summary + a results table so the user can see which
 *      rows succeeded vs failed (and why).
 *   6. Closing the modal triggers `router.refresh()` so any newly
 *      created sites appear in the table immediately.
 */
type RowOutcome = {
  row: number;
  live_url: string;
  staging_url: string | null;
  status: "created" | "skipped" | "failed";
  website_id?: string;
  error?: string;
};

type ImportResponse = {
  total: number;
  created: number;
  skipped: number;
  failed: number;
  results: RowOutcome[];
};

type UploadState =
  | { kind: "idle" }
  | { kind: "uploading" }
  | { kind: "done"; data: ImportResponse }
  | { kind: "error"; msg: string };

export function BulkImportWebsitesModal() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [state, setState] = useState<UploadState>({ kind: "idle" });
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // True once we've successfully created at least one website — used
  // to fire router.refresh() when the modal closes so the table reloads.
  const refreshOnClose = useRef(false);

  // Close on Esc (and refresh if needed).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && state.kind !== "uploading") closeModal();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, state]);

  function closeModal() {
    setOpen(false);
    setFile(null);
    setState({ kind: "idle" });
    setDragOver(false);
    if (refreshOnClose.current) {
      refreshOnClose.current = false;
      router.refresh();
    }
  }

  async function uploadFile(f: File) {
    setState({ kind: "uploading" });
    const fd = new FormData();
    fd.append("file", f);
    try {
      const res = await fetch("/api/websites/bulk-import", {
        method: "POST",
        body: fd,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setState({
          kind: "error",
          msg: body.error ?? `Upload failed (${res.status})`,
        });
        return;
      }
      setState({ kind: "done", data: body as ImportResponse });
      if ((body as ImportResponse).created > 0) {
        refreshOnClose.current = true;
      }
    } catch (e) {
      setState({
        kind: "error",
        msg: `Network error: ${(e as Error).message}`,
      });
    }
  }

  function onFileSelected(f: File | undefined) {
    if (!f) return;
    setFile(f);
    setState({ kind: "idle" });
  }

  function onDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragOver(false);
    const f = e.dataTransfer.files[0];
    if (f) onFileSelected(f);
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-[color:var(--bg)]"
        title="Import multiple websites from an Excel file"
      >
        <FileUp size={14} /> Bulk import
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4 text-left"
          onClick={() => state.kind !== "uploading" && closeModal()}
        >
          <div
            className="card w-full max-w-2xl p-5 shadow-xl max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="bulk-import-title"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2
                  id="bulk-import-title"
                  className="text-lg font-semibold inline-flex items-center gap-2"
                >
                  <FileUp size={18} /> Bulk import websites
                </h2>
                <p className="text-sm text-[color:var(--muted)] mt-0.5">
                  Upload an Excel file with two columns:{" "}
                  <strong>Live URL</strong> and{" "}
                  <strong>Staging URL</strong> (optional).
                </p>
              </div>
              <button
                onClick={closeModal}
                disabled={state.kind === "uploading"}
                aria-label="Close"
                className="h-7 w-7 grid place-items-center rounded-md border hover:bg-[color:var(--bg)] disabled:opacity-50"
              >
                <X size={14} />
              </button>
            </div>

            {/* Template download */}
            <a
              href="/api/websites/bulk-template"
              className="mt-4 inline-flex items-center gap-1.5 text-xs text-brand-600 hover:underline"
            >
              <Download size={12} /> Download template (.xlsx)
            </a>

            {/* ── Drop zone ─────────────────────────────────────── */}
            {state.kind !== "done" && (
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={onDrop}
                className={`mt-4 rounded-lg border-2 border-dashed p-6 text-center transition-colors ${
                  dragOver
                    ? "border-brand-500 bg-brand-500/5"
                    : "border-[color:var(--bdr)] hover:bg-[color:var(--bg)]"
                }`}
              >
                <Upload
                  size={28}
                  className="mx-auto text-[color:var(--muted)] mb-2"
                />
                <p className="text-sm font-medium">
                  Drop your .xlsx file here, or{" "}
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="text-brand-600 hover:underline"
                  >
                    browse
                  </button>
                </p>
                <p className="text-xs text-[color:var(--muted)] mt-1">
                  Excel workbook (.xlsx) up to 4 MB
                </p>
                {file && (
                  <p className="mt-3 text-xs inline-flex items-center gap-1.5 rounded-md border px-2 py-1 bg-[color:var(--bg)]">
                    <FileUp size={12} />
                    <span className="font-medium">{file.name}</span>
                    <span className="text-[color:var(--muted)]">
                      ({(file.size / 1024).toFixed(1)} KB)
                    </span>
                    <button
                      type="button"
                      onClick={() => setFile(null)}
                      disabled={state.kind === "uploading"}
                      className="ml-1 text-[color:var(--muted)] hover:text-down disabled:opacity-50"
                      aria-label="Clear file"
                    >
                      <X size={11} />
                    </button>
                  </p>
                )}
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  className="hidden"
                  onChange={(e) => onFileSelected(e.target.files?.[0])}
                />
              </div>
            )}

            {/* ── Error banner ──────────────────────────────────── */}
            {state.kind === "error" && (
              <div className="mt-3 rounded-md border border-down/30 bg-down/10 px-3 py-2 text-sm text-down inline-flex items-start gap-2">
                <AlertCircle size={14} className="shrink-0 mt-0.5" />
                <span>{state.msg}</span>
              </div>
            )}

            {/* ── Results ──────────────────────────────────────── */}
            {state.kind === "done" && (
              <div className="mt-4">
                <ImportResults data={state.data} />
              </div>
            )}

            {/* ── Footer actions ────────────────────────────────── */}
            <div className="mt-5 flex items-center justify-end gap-2">
              {state.kind === "done" ? (
                <button
                  onClick={closeModal}
                  className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-3 py-1.5 text-sm text-white hover:bg-brand-700"
                >
                  Done
                </button>
              ) : (
                <>
                  <button
                    onClick={closeModal}
                    disabled={state.kind === "uploading"}
                    className="rounded-md border px-3 py-1.5 text-sm hover:bg-[color:var(--bg)] disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => file && uploadFile(file)}
                    disabled={!file || state.kind === "uploading"}
                    className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-3 py-1.5 text-sm text-white hover:bg-brand-700 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {state.kind === "uploading" ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <Upload size={14} />
                    )}
                    {state.kind === "uploading" ? "Importing…" : "Import"}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/**
 * Renders the per-row result table once the server responds.
 */
function ImportResults({ data }: { data: ImportResponse }) {
  return (
    <>
      <div className="grid grid-cols-4 gap-2">
        <SummaryCard label="Total" value={data.total} tone="muted" />
        <SummaryCard
          label="Created"
          value={data.created}
          tone={data.created > 0 ? "up" : "muted"}
        />
        <SummaryCard
          label="Skipped"
          value={data.skipped}
          tone={data.skipped > 0 ? "warn" : "muted"}
        />
        <SummaryCard
          label="Failed"
          value={data.failed}
          tone={data.failed > 0 ? "down" : "muted"}
        />
      </div>

      <div className="mt-3 card overflow-hidden">
        <div className="max-h-72 overflow-y-auto">
          <table className="w-full text-sm">
            <thead className="bg-[color:var(--bg)] border-b sticky top-0">
              <tr>
                <th className="px-3 py-2 text-left text-[11px] uppercase tracking-wider text-[color:var(--muted)] w-12">
                  Row
                </th>
                <th className="px-3 py-2 text-left text-[11px] uppercase tracking-wider text-[color:var(--muted)]">
                  Live URL
                </th>
                <th className="px-3 py-2 text-left text-[11px] uppercase tracking-wider text-[color:var(--muted)] w-24">
                  Status
                </th>
              </tr>
            </thead>
            <tbody>
              {data.results.map((r) => (
                <tr key={r.row} className="border-t">
                  <td className="px-3 py-2 align-top text-[color:var(--muted)] tabular-nums">
                    {r.row}
                  </td>
                  <td className="px-3 py-2 align-top">
                    <div className="font-mono text-xs truncate max-w-md">
                      {r.live_url}
                    </div>
                    {r.error && (
                      <div
                        className={`text-xs mt-0.5 ${
                          r.status === "skipped" ? "text-warn" : "text-down"
                        }`}
                      >
                        {r.error}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2 align-top">
                    {r.status === "created" && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-up/10 text-up border border-up/30 px-2 py-0.5 text-[11px] font-semibold">
                        <CheckCircle2 size={11} /> Created
                      </span>
                    )}
                    {r.status === "skipped" && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-warn/10 text-warn border border-warn/30 px-2 py-0.5 text-[11px] font-semibold">
                        <SkipForward size={11} /> Skipped
                      </span>
                    )}
                    {r.status === "failed" && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-down/10 text-down border border-down/30 px-2 py-0.5 text-[11px] font-semibold">
                        <AlertCircle size={11} /> Failed
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

function SummaryCard({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: "up" | "warn" | "down" | "muted";
}) {
  const toneClass =
    tone === "up"
      ? "text-up"
      : tone === "warn"
        ? "text-warn"
        : tone === "down"
          ? "text-down"
          : "";
  return (
    <div className="card px-3 py-2.5">
      <div className="text-[10px] uppercase tracking-wider text-[color:var(--muted)] font-semibold">
        {label}
      </div>
      <div className={`mt-0.5 text-xl font-semibold ${toneClass}`}>{value}</div>
    </div>
  );
}
