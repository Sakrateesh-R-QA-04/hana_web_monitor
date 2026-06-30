"use client";

import { useEffect, useState } from "react";
import { Monitor, X } from "lucide-react";
import type { CompatBrowserSpec } from "@/types/database";
import { HanaLoader } from "@/components/HanaLoader";

/**
 * Default browser matrix — 5 screenshots, covers ~95% of real-world engines:
 *   - Chromium desktop    → Chrome, Edge, Brave, Opera
 *   - Firefox desktop     → Firefox
 *   - WebKit desktop      → Safari (macOS)
 *   - Chromium mobile     → Android Chrome (via Pixel 8 device profile)
 *   - WebKit mobile       → iOS Safari (via iPhone 15 device profile)
 */
const QUICK: CompatBrowserSpec[] = [
  { engine: "chromium", name: "Chrome (desktop)", viewport: "1920x1080" },
  { engine: "webkit", name: "Safari (iPad)", viewport: "1024x1366", device: "iPad Pro 11" },
  { engine: "webkit", name: "Safari (iOS)", viewport: "390x844", device: "iPhone 15" },
  { engine: "chromium", name: "Chrome (Android)", viewport: "390x844", device: "Pixel 8" },
];

const FULL: CompatBrowserSpec[] = [
  { engine: "chromium", name: "Chrome (desktop)", viewport: "1920x1080" },
  { engine: "firefox", name: "Firefox (desktop)", viewport: "1920x1080" },
  { engine: "webkit", name: "Safari (desktop)", viewport: "1440x900" },
  { engine: "webkit", name: "Safari (iPad)", viewport: "1024x1366", device: "iPad Pro 11" },
  { engine: "webkit", name: "Safari (iOS)", viewport: "390x844", device: "iPhone 15" },
  { engine: "chromium", name: "Chrome (Android)", viewport: "390x844", device: "Pixel 8" },
];

type Target = "live" | "staging";

export function RunCompatTestButton({
  websiteId,
  stagingUrl,
}: {
  websiteId: string;
  stagingUrl: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [matrix, setMatrix] = useState<"quick" | "full">("quick");
  const [target, setTarget] = useState<Target>("live");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  async function onRun() {
    setBusy(true);
    setErr(null);
    try {
      const browsers = matrix === "full" ? FULL : QUICK;
      const res = await fetch(`/api/websites/${websiteId}/compat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          browsers,
          targetUrl: target === "staging" && stagingUrl ? stagingUrl : undefined,
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Failed to queue build");
      setOpen(false);
      // Hard navigate so the compat page re-fetches its server data fresh.
      // `router.push` + `router.refresh` sometimes races with Next's RSC
      // cache when the query param changes on the same route — a full
      // location change bypasses all caching layers.
      window.location.href = `/dashboard/websites/${websiteId}/compat?build=${body.build.id}`;
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  }

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-[color:var(--bg)]"
      >
        <Monitor size={14} /> Run compatibility test
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4 text-left"
          onClick={() => !busy && setOpen(false)}
        >
          <div
            className="card w-full max-w-md p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">Compatibility test</h2>
                <p className="text-xs text-[color:var(--muted)] mt-0.5">
                  Launches real Chromium, Firefox, and WebKit headless browsers
                  via Playwright and captures a screenshot of each. Free,
                  runs locally. Typically finishes in 30–60 seconds.
                </p>
              </div>
              <button
                onClick={() => !busy && setOpen(false)}
                aria-label="Close"
                className="h-7 w-7 grid place-items-center rounded-md border hover:bg-[color:var(--bg)]"
              >
                <X size={14} />
              </button>
            </div>

            <div className="mt-4">
              <div className="text-xs text-[color:var(--muted)] mb-1.5">
                Browser matrix
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  onClick={() => setMatrix("quick")}
                  className={`rounded-md border px-2.5 py-2 text-sm text-left hover:bg-[color:var(--bg)] ${
                    matrix === "quick"
                      ? "border-brand-600 bg-brand-500/10 text-brand-600 font-medium"
                      : ""
                  }`}
                >
                  <div className="font-medium">Quick (4)</div>
                  <div className="text-xs text-[color:var(--muted)] font-normal">
                    Chrome desktop + iPad + iOS Safari + Android
                  </div>
                </button>
                <button
                  onClick={() => setMatrix("full")}
                  className={`rounded-md border px-2.5 py-2 text-sm text-left hover:bg-[color:var(--bg)] ${
                    matrix === "full"
                      ? "border-brand-600 bg-brand-500/10 text-brand-600 font-medium"
                      : ""
                  }`}
                >
                  <div className="font-medium">Full (6)</div>
                  <div className="text-xs text-[color:var(--muted)] font-normal">
                    Quick + Firefox + macOS Safari
                  </div>
                </button>
              </div>
            </div>

            {stagingUrl && (
              <div className="mt-4">
                <div className="text-xs text-[color:var(--muted)] mb-1.5">
                  Target
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    onClick={() => setTarget("live")}
                    className={`rounded-md border px-2.5 py-1.5 text-sm hover:bg-[color:var(--bg)] ${
                      target === "live"
                        ? "border-brand-600 bg-brand-500/10 text-brand-600 font-medium"
                        : ""
                    }`}
                  >
                    Live
                  </button>
                  <button
                    onClick={() => setTarget("staging")}
                    className={`rounded-md border px-2.5 py-1.5 text-sm hover:bg-[color:var(--bg)] ${
                      target === "staging"
                        ? "border-brand-600 bg-brand-500/10 text-brand-600 font-medium"
                        : ""
                    }`}
                  >
                    Staging
                  </button>
                </div>
              </div>
            )}

            {err && (
              <p className="mt-3 text-sm text-down">{err}</p>
            )}

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                onClick={() => setOpen(false)}
                disabled={busy}
                className="rounded-md border px-3 py-1.5 text-sm hover:bg-[color:var(--bg)]"
              >
                Cancel
              </button>
              <button
                onClick={onRun}
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-3 py-1.5 text-sm text-white hover:bg-brand-700 disabled:opacity-60"
              >
                {busy && <HanaLoader size={14} />}
                {busy ? "Queueing…" : "Queue test"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
