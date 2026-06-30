"use client";

import { useEffect, useState } from "react";
import { format, formatDistanceToNow } from "date-fns";
import {
  CheckCircle2,
  XCircle,
  Loader2,
  AlertCircle,
  X,
  Download,
} from "lucide-react";
import type { CompatBuild, CompatScreenshot } from "@/types/database";
import { HanaLoader } from "@/components/HanaLoader";

type SignedScreenshot = CompatScreenshot & { signed_url?: string | null };
type SignedBuild = Omit<CompatBuild, "screenshots"> & {
  screenshots: SignedScreenshot[];
};

const POLL_INTERVAL_MS = 3000;
const TERMINAL_STATUSES: CompatBuild["status"][] = ["completed", "failed"];

/**
 * Human-readable hint about what the worker is doing right now, based on
 * the build's current status and how long it's been sitting there. Helps
 * users tell "still working" from "worker is stuck" without reading code.
 */
function getStatusHint(
  status: CompatBuild["status"],
  elapsedMs: number,
  captured: number,
  total: number,
  currentCapture: string | null
): { text: string; tone: "normal" | "warn" } {
  const secs = Math.floor(elapsedMs / 1000);

  if (status === "queued") {
    if (secs < 30)
      return {
        text: "Worker polls every 30 seconds — will pick this up shortly…",
        tone: "normal",
      };
    if (secs < 90)
      return {
        text: "Worker should have claimed this by now — one more poll cycle…",
        tone: "normal",
      };
    if (secs < 180)
      return {
        text:
          "No worker response in ~2 minutes. Restart the Next.js server (`npm run dev`) to re-start the built-in worker.",
        tone: "warn",
      };
    return {
      text:
        "Worker appears to be offline. Restart `npm run dev` — this build will be auto-failed after 10 minutes if nothing happens.",
      tone: "warn",
    };
  }

  if (status === "running") {
    if (currentCapture) {
      if (secs > 90)
        return {
          text: `Still capturing ${currentCapture} after ${secs}s — will time out after 90s if the page doesn't respond.`,
          tone: "warn",
        };
      return {
        text: `Capturing ${currentCapture}… (${captured}/${total} done)`,
        tone: "normal",
      };
    }
    if (secs < 10)
      return {
        text: "Launching Playwright — cold-starting browser binary (first use of the day is slow)…",
        tone: "normal",
      };
    if (secs < 60 && captured === 0)
      return {
        text: `Browser still launching (${secs}s) — on Windows, the first launch may prompt for firewall access. Check for a system dialog.`,
        tone: "normal",
      };
    if (secs >= 60 && captured === 0)
      return {
        text: `Browser hasn't opened after ${secs}s — likely a Windows firewall prompt was dismissed. We'll auto-fail after 65s total and move on to the next engine.`,
        tone: "warn",
      };
    if (captured < total) {
      const remaining = total - captured;
      return {
        text: `Between captures — ${remaining} browser${remaining === 1 ? "" : "s"} remaining…`,
        tone: "normal",
      };
    }
    if (secs > 120)
      return {
        text: "Taking longer than usual — site may be loading heavy assets.",
        tone: "warn",
      };
    return { text: "Finalising and uploading screenshots…", tone: "normal" };
  }

  return { text: "", tone: "normal" };
}

export function CompatBuildResults({
  websiteId,
  initialBuild,
}: {
  websiteId: string;
  initialBuild: SignedBuild;
}) {
  const [build, setBuild] = useState<SignedBuild>(initialBuild);
  const [lightbox, setLightbox] = useState<SignedScreenshot | null>(null);
  // "now" ticks once per second so the progressive hint updates without
  // waiting for the 3-second poll. Initialised to null so SSR renders the
  // hint-less version — otherwise the server picks a time, the client
  // re-mounts with a different time, and hydration mismatches.
  const [now, setNow] = useState<number | null>(null);

  // Poll while queued/running.
  useEffect(() => {
    if (TERMINAL_STATUSES.includes(build.status)) return;
    const interval = setInterval(async () => {
      try {
        const res = await fetch(
          `/api/websites/${websiteId}/compat/${build.id}`,
          { cache: "no-store" }
        );
        if (!res.ok) return;
        const body = await res.json();
        if (body?.build) setBuild(body.build);
      } catch {
        // transient network hiccup — just try again next tick
      }
    }, POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [build.status, build.id, websiteId]);

  // Second-granularity timer — only runs while the build is in-flight.
  // Seeds `now` on mount (client-only) and ticks every second.
  useEffect(() => {
    if (TERMINAL_STATUSES.includes(build.status)) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [build.status]);

  // Close lightbox on Esc.
  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightbox(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightbox]);

  const totalBrowsers = build.browsers.length;
  const captured = build.screenshots.filter((s) => s.storage_path).length;
  // Aggregate compat-checklist telemetry.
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
  const slowestLoadMs =
    loadTimes.length === 0 ? null : Math.max(...loadTimes);
  // When `now` is null (server render / pre-mount) we skip the hint —
  // prevents a hydration mismatch from time-dependent text.
  const elapsedMs = now == null ? 0 : now - new Date(build.started_at).getTime();

  // The worker marks the next-to-be-processed browser with a placeholder
  // row that has neither storage_path nor error. Detect it for the hint.
  const inProgress = build.screenshots.find(
    (s) => !s.storage_path && !s.error
  );
  const currentCapture = inProgress
    ? `${inProgress.name} (${inProgress.engine})`
    : null;

  const hint =
    now == null
      ? { text: "", tone: "normal" as const }
      : getStatusHint(
          build.status,
          elapsedMs,
          captured,
          totalBrowsers,
          currentCapture
        );

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="card p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <StatusIcon status={build.status} />
              <span className="font-semibold capitalize">{build.status}</span>
              <span className="text-xs text-[color:var(--muted)]">
                · {captured}/{totalBrowsers} browsers captured
              </span>
            </div>
            {hint.text && (
              <div
                className={`mt-1 text-xs ${
                  hint.tone === "warn"
                    ? "text-warn"
                    : "text-[color:var(--muted)]"
                }`}
              >
                {hint.text}
              </div>
            )}
            <div className="text-sm text-[color:var(--muted)] mt-1 break-all">
              {build.target_url}
            </div>
            <div className="text-xs text-[color:var(--muted)] mt-1">
              Started {formatDistanceToNow(new Date(build.started_at))} ago
              {build.finished_at && (
                <>
                  {" · "}
                  finished{" "}
                  {format(new Date(build.finished_at), "MMM d, HH:mm:ss")}
                </>
              )}
            </div>
            {build.error_message && (
              <div className="mt-2 text-sm text-down">
                {build.error_message}
              </div>
            )}
          </div>
          <div className="flex items-center gap-2">
            {!TERMINAL_STATUSES.includes(build.status) && (
              <div className="flex items-center gap-2 text-sm text-[color:var(--muted)]">
                <HanaLoader size={16} />
                <span>Polling every 3 seconds…</span>
              </div>
            )}
            {build.status === "completed" && (
              <a
                href={`/api/websites/${websiteId}/compat/${build.id}/pdf`}
                className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-[color:var(--bg)]"
                title="Download compatibility report (PDF)"
              >
                <Download size={14} /> Download report
              </a>
            )}
          </div>
        </div>

        {/* Build-level checklist summary — shown when at least one browser
            actually loaded the page so the metrics are meaningful. */}
        {captured > 0 && TERMINAL_STATUSES.includes(build.status) && (
          <div className="mt-3 grid gap-2 sm:grid-cols-3 text-sm">
            <SummaryCell
              label="JS errors"
              value={totalJsErrors}
              tone={totalJsErrors > 0 ? "down" : "up"}
              suffix={
                totalJsErrors > 0
                  ? `across ${captured} browser${captured === 1 ? "" : "s"}`
                  : "no console.error events"
              }
            />
            <SummaryCell
              label="Network failures"
              value={totalNetFails}
              tone={totalNetFails > 0 ? "warn" : "up"}
              suffix={
                totalNetFails > 0
                  ? "4xx/5xx + failed requests"
                  : "all assets loaded"
              }
            />
            <SummaryCell
              label="Avg load time"
              value={avgLoadMs == null ? "—" : `${(avgLoadMs / 1000).toFixed(2)}s`}
              tone={
                avgLoadMs == null
                  ? "neutral"
                  : avgLoadMs > 5000
                    ? "down"
                    : avgLoadMs > 3000
                      ? "warn"
                      : "up"
              }
              suffix={
                slowestLoadMs != null && slowestLoadMs !== avgLoadMs
                  ? `slowest ${(slowestLoadMs / 1000).toFixed(2)}s`
                  : undefined
              }
            />
          </div>
        )}
      </div>

      {/* Screenshots grid */}
      {build.screenshots.length > 0 ? (
        <div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3">
          {build.screenshots.map((s, i) => (
            <ScreenshotCard
              key={`${s.engine}-${s.name}-${i}`}
              shot={s}
              onOpen={() => s.signed_url && setLightbox(s)}
            />
          ))}
        </div>
      ) : build.status === "queued" ? (
        <div className="card p-8 text-center text-sm text-[color:var(--muted)]">
          <HanaLoader size={32} label="Waiting for worker to pick up the build…" />
          <div className="mt-2">
            The built-in worker polls every 30 seconds. If nothing happens for
            more than a minute, restart <code>npm run dev</code>.
          </div>
        </div>
      ) : build.status === "running" ? (
        <div className="card p-8 text-center">
          <HanaLoader size={32} label="Launching browsers…" />
        </div>
      ) : null}

      {/* Lightbox */}
      {lightbox && lightbox.signed_url && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/80 p-4 text-left"
          onClick={() => setLightbox(null)}
        >
          <button
            onClick={() => setLightbox(null)}
            aria-label="Close"
            className="absolute top-4 right-4 h-8 w-8 grid place-items-center rounded-md bg-white/10 text-white hover:bg-white/20"
          >
            <X size={16} />
          </button>
          <div
            className="max-w-[95vw] max-h-[90vh] overflow-auto rounded-lg bg-white"
            onClick={(e) => e.stopPropagation()}
          >
            <img
              src={lightbox.signed_url}
              alt={`${lightbox.name} (${lightbox.viewport})`}
              className="block max-w-none"
            />
          </div>
          <div className="absolute bottom-4 left-1/2 -translate-x-1/2 text-white text-sm bg-black/60 px-3 py-1.5 rounded-md">
            {lightbox.name} · {lightbox.device ?? lightbox.viewport}
          </div>
        </div>
      )}
    </div>
  );
}

function SummaryCell({
  label,
  value,
  tone,
  suffix,
}: {
  label: string;
  value: string | number;
  tone: "up" | "down" | "warn" | "neutral";
  suffix?: string;
}) {
  const valueClass =
    tone === "up"
      ? "text-up"
      : tone === "down"
        ? "text-down"
        : tone === "warn"
          ? "text-warn"
          : "text-[color:var(--fg)]";
  return (
    <div className="rounded-md border bg-[color:var(--bg)]/40 px-3 py-2">
      <div className="text-[11px] uppercase tracking-wide text-[color:var(--muted)]">
        {label}
      </div>
      <div className={`text-lg font-semibold leading-tight ${valueClass}`}>
        {value}
      </div>
      {suffix && (
        <div className="text-[11px] text-[color:var(--muted)] truncate mt-0.5">
          {suffix}
        </div>
      )}
    </div>
  );
}

function StatusIcon({ status }: { status: CompatBuild["status"] }) {
  if (status === "completed")
    return <CheckCircle2 size={18} className="text-up" />;
  if (status === "failed") return <XCircle size={18} className="text-down" />;
  if (status === "running")
    return <Loader2 size={18} className="text-brand-600 animate-spin" />;
  return <AlertCircle size={18} className="text-[color:var(--muted)]" />;
}

function ScreenshotCard({
  shot,
  onOpen,
}: {
  shot: SignedScreenshot;
  onOpen: () => void;
}) {
  // Source of truth for "did this capture succeed" is the storage_path —
  // not the error string. A capture might write a benign error message
  // alongside a successful storage_path (e.g. partial-upload retry).
  const captured = Boolean(shot.storage_path);
  const hasImage = Boolean(shot.signed_url);
  const jsErr = shot.console_errors ?? 0;
  const netErr = shot.network_failures ?? 0;
  const loadMs = shot.load_time_ms ?? null;
  return (
    <div className="card overflow-hidden">
      <div className="px-3 py-2 border-b flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-medium truncate">{shot.name}</div>
          <div className="text-xs text-[color:var(--muted)] truncate">
            {shot.engine} · {shot.device ?? shot.viewport}
          </div>
        </div>
        {captured ? (
          <span className="shrink-0 inline-flex items-center gap-1 text-[11px] text-up bg-up/10 border border-up/20 rounded px-1.5 py-0.5">
            <CheckCircle2 size={12} /> captured
          </span>
        ) : shot.error ? (
          <span className="shrink-0 inline-flex items-center gap-1 text-[11px] text-down bg-down/10 border border-down/20 rounded px-1.5 py-0.5">
            <XCircle size={12} /> failed
          </span>
        ) : null}
      </div>
      {captured && (jsErr > 0 || netErr > 0 || loadMs != null) && (
        <div className="px-3 py-1.5 border-b flex flex-wrap items-center gap-1.5 text-[11px] bg-[color:var(--bg)]/50">
          {loadMs != null && (
            <span
              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 border ${
                loadMs > 5000
                  ? "border-down/30 text-down bg-down/5"
                  : loadMs > 3000
                    ? "border-warn/30 text-warn bg-warn/5"
                    : "border-[color:var(--border)] text-[color:var(--muted)]"
              }`}
              title="Page load time (loadEventEnd – navigationStart)"
            >
              ⏱ {(loadMs / 1000).toFixed(2)}s
            </span>
          )}
          {jsErr > 0 && (
            <span
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 border border-down/30 text-down bg-down/5"
              title={
                shot.console_error_samples?.join("\n") ??
                "JavaScript errors / console.error events"
              }
            >
              ⚠ {jsErr} JS error{jsErr === 1 ? "" : "s"}
            </span>
          )}
          {netErr > 0 && (
            <span
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 border border-warn/30 text-warn bg-warn/5"
              title={
                shot.network_failure_samples?.join("\n") ??
                "Network responses ≥400 or failed requests"
              }
            >
              ✕ {netErr} net fail{netErr === 1 ? "" : "s"}
            </span>
          )}
        </div>
      )}
      {hasImage ? (
        <button
          onClick={onOpen}
          className="block w-full aspect-[4/3] bg-[color:var(--bg)] overflow-hidden group"
        >
          <img
            src={shot.signed_url!}
            alt={`${shot.name} screenshot`}
            loading="lazy"
            className="w-full h-full object-cover object-top group-hover:scale-[1.02] transition-transform"
          />
        </button>
      ) : (
        <div className="aspect-[4/3] bg-[color:var(--bg)] grid place-items-center p-4 text-center">
          <div className="text-xs text-[color:var(--muted)]">
            {shot.error ?? "not yet captured"}
          </div>
        </div>
      )}
    </div>
  );
}
