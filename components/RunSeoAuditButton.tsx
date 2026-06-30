"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Play, X, ChevronDown, Monitor } from "lucide-react";
import type { SeoEnvironment } from "@/types/database";
import { HanaLoader, HanaLoaderOverlay } from "@/components/HanaLoader";

/**
 * "Run SEO audit" button. Click opens a confirm modal that asks the user
 * to choose:
 *   - environment (live or staging — only when staging_url is configured)
 *   - whether to also queue a cross-browser compatibility test in parallel
 *
 * On submit, posts to /api/websites/[id]/seo and (optionally) queues a
 * Quick-matrix compat build. Both run async; the SEO report page shows a
 * combined view by fetching the most recent compat build for this website.
 *
 * The "Audit started…" toast clears when:
 *   1. The audit finishes (runningNow transitions true → false), OR
 *   2. 8 seconds pass (belt-and-suspenders auto-dismiss), OR
 *   3. The user dismisses it manually.
 */

// Default Quick browser matrix — same 3 browsers used by the standalone
// compat page button. Kept in sync intentionally.
const QUICK_COMPAT_MATRIX = [
  { engine: "chromium", name: "Chrome (desktop)", viewport: "1920x1080" },
  { engine: "webkit", name: "Safari (iPad)", viewport: "1024x1366", device: "iPad Pro 11" },
  { engine: "webkit", name: "Safari (iOS)", viewport: "390x844", device: "iPhone 15" },
  { engine: "chromium", name: "Chrome (Android)", viewport: "390x844", device: "Pixel 8" },
] as const;

export function RunSeoAuditButton({
  websiteId,
  runningNow,
  hasStaging = false,
}: {
  websiteId: string;
  runningNow: boolean;
  hasStaging?: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmEnv, setConfirmEnv] = useState<SeoEnvironment>("live");
  const [includeCompat, setIncludeCompat] = useState(true);
  const prevRunningRef = useRef(runningNow);

  useEffect(() => {
    if (prevRunningRef.current && !runningNow) {
      setMsg(null);
    }
    prevRunningRef.current = runningNow;
  }, [runningNow]);

  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 8000);
    return () => clearTimeout(t);
  }, [msg]);

  useEffect(() => {
    if (!err) return;
    const t = setTimeout(() => setErr(null), 10000);
    return () => clearTimeout(t);
  }, [err]);

  // Esc closes the confirm modal.
  useEffect(() => {
    if (!confirmOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setConfirmOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmOpen]);

  function openConfirm(env: SeoEnvironment) {
    setConfirmEnv(env);
    setConfirmOpen(true);
  }

  async function runAudit() {
    setBusy(true);
    setMsg(null);
    setErr(null);
    setConfirmOpen(false);
    try {
      // 1. Queue the SEO audit
      const seoRes = await fetch(`/api/websites/${websiteId}/seo`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ environment: confirmEnv }),
      });
      const seoBody = await seoRes.json();
      if (!seoRes.ok) {
        throw new Error(seoBody.error ?? "Failed to start SEO audit");
      }

      // 2. Optionally queue a parallel compat build
      let compatQueued = false;
      if (includeCompat) {
        try {
          const compatRes = await fetch(`/api/websites/${websiteId}/compat`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ browsers: QUICK_COMPAT_MATRIX }),
          });
          if (compatRes.ok) compatQueued = true;
        } catch {
          /* compat is best-effort — don't fail the whole flow */
        }
      }

      const envLabel = confirmEnv === "staging" ? "Staging" : "Live";
      const compatTail = compatQueued ? " + compatibility test" : "";
      setMsg(
        seoBody.queued
          ? `${envLabel} audit${compatTail} started — you can navigate away; we'll notify you when it's done.`
          : (seoBody.reason ?? `${envLabel} audit queued.`)
      );
      router.refresh();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  const disabled = busy || runningNow;
  const mainLabel = runningNow
    ? "Audit in progress…"
    : busy
      ? "Starting…"
      : "Run SEO audit";

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="inline-flex items-stretch">
        <button
          onClick={() => openConfirm("live")}
          disabled={disabled}
          className={`inline-flex items-center gap-1.5 bg-brand-600 px-3 py-1.5 text-sm text-white hover:bg-brand-700 disabled:opacity-60 transition-colors ${
            hasStaging ? "rounded-l-md border-r border-brand-700" : "rounded-md"
          }`}
        >
          {disabled ? <HanaLoader size={14} /> : <Play size={14} />}
          {mainLabel}
        </button>
        {hasStaging && (
          <EnvDropdown
            disabled={disabled}
            onPick={(env) => openConfirm(env)}
          />
        )}
      </div>

      {msg && (
        <span className="inline-flex items-center gap-1 text-xs text-up bg-up/10 border border-up/20 rounded px-2 py-0.5 max-w-xs">
          <span className="truncate">{msg}</span>
          <button
            type="button"
            onClick={() => setMsg(null)}
            className="shrink-0 rounded-sm hover:bg-up/20 p-0.5"
            aria-label="Dismiss"
          >
            <X size={10} />
          </button>
        </span>
      )}
      {err && (
        <span className="inline-flex items-center gap-1 text-xs text-down bg-down/10 border border-down/20 rounded px-2 py-0.5 max-w-xs">
          <span className="truncate">{err}</span>
          <button
            type="button"
            onClick={() => setErr(null)}
            className="shrink-0 rounded-sm hover:bg-down/20 p-0.5"
            aria-label="Dismiss"
          >
            <X size={10} />
          </button>
        </span>
      )}
      <HanaLoaderOverlay show={busy} label="Starting audit…" />

      {/* Confirm modal */}
      {confirmOpen && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4 text-left"
          onClick={() => setConfirmOpen(false)}
        >
          <div
            className="card w-full max-w-md p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">Run SEO audit</h2>
                <p className="text-xs text-[color:var(--muted)] mt-0.5">
                  Crawls up to 50 pages and runs ~70 SEO/Go-Live rules.
                  Typically finishes in 60–120 seconds.
                </p>
              </div>
              <button
                onClick={() => setConfirmOpen(false)}
                aria-label="Close"
                className="h-7 w-7 grid place-items-center rounded-md border hover:bg-[color:var(--bg)]"
              >
                <X size={14} />
              </button>
            </div>

            {hasStaging && (
              <div className="mt-4">
                <div className="text-xs text-[color:var(--muted)] mb-1.5">
                  Environment
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    onClick={() => setConfirmEnv("live")}
                    className={`rounded-md border px-2.5 py-1.5 text-sm hover:bg-[color:var(--bg)] ${
                      confirmEnv === "live"
                        ? "border-brand-600 bg-brand-500/10 text-brand-600 font-medium"
                        : ""
                    }`}
                  >
                    Live
                  </button>
                  <button
                    onClick={() => setConfirmEnv("staging")}
                    className={`rounded-md border px-2.5 py-1.5 text-sm hover:bg-[color:var(--bg)] ${
                      confirmEnv === "staging"
                        ? "border-brand-600 bg-brand-500/10 text-brand-600 font-medium"
                        : ""
                    }`}
                  >
                    Staging
                  </button>
                </div>
              </div>
            )}

            <div className="mt-4">
              <label className="flex items-start gap-2 cursor-pointer rounded-md border px-3 py-2.5 hover:bg-[color:var(--bg)]">
                <input
                  type="checkbox"
                  checked={includeCompat}
                  onChange={(e) => setIncludeCompat(e.target.checked)}
                  className="mt-0.5 accent-brand-600"
                />
                <div className="min-w-0">
                  <div className="text-sm font-medium inline-flex items-center gap-1.5">
                    <Monitor size={14} /> Also run compatibility test
                  </div>
                  <div className="text-xs text-[color:var(--muted)] mt-0.5">
                    Captures cross-browser + responsive screenshots (Chrome
                    desktop, iPad, iOS Safari, Android) in parallel and
                    collects JS errors, network failures, and page load
                    timing per browser. Adds about 40–70 seconds.
                  </div>
                </div>
              </label>
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                onClick={() => setConfirmOpen(false)}
                className="rounded-md border px-3 py-1.5 text-sm hover:bg-[color:var(--bg)]"
              >
                Cancel
              </button>
              <button
                onClick={runAudit}
                className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-3 py-1.5 text-sm text-white hover:bg-brand-700"
              >
                <Play size={14} />
                Run {confirmEnv === "staging" ? "on staging" : "on live"}
                {includeCompat ? " + compat" : ""}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function EnvDropdown({
  disabled,
  onPick,
}: {
  disabled: boolean;
  onPick: (env: SeoEnvironment) => void;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onClick = () => setOpen(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("click", onClick);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("click", onClick);
    };
  }, [open]);

  return (
    <div className="relative" onClick={(e) => e.stopPropagation()}>
      <button
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        aria-label="Choose environment"
        aria-expanded={open}
        aria-haspopup="menu"
        className="inline-flex items-center rounded-r-md bg-brand-600 px-2 py-1.5 text-white hover:bg-brand-700 disabled:opacity-60 transition-colors"
      >
        <ChevronDown size={14} />
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full mt-1 w-48 rounded-md border bg-[color:var(--card)] shadow-lg z-20 overflow-hidden"
        >
          <button
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onPick("live");
            }}
            className="w-full text-left px-3 py-2 text-sm hover:bg-[color:var(--bg)]"
          >
            <div className="font-medium">Run on Live</div>
            <div className="text-xs text-[color:var(--muted)]">
              Audit the production URL
            </div>
          </button>
          <button
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onPick("staging");
            }}
            className="w-full text-left px-3 py-2 text-sm hover:bg-[color:var(--bg)] border-t"
          >
            <div className="font-medium">Run on Staging</div>
            <div className="text-xs text-[color:var(--muted)]">
              Audit the staging URL
            </div>
          </button>
        </div>
      )}
    </div>
  );
}
