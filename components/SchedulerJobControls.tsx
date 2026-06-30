"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import {
  INTERVALS_FOR_JOB,
  type ScheduledInterval,
  type ScheduledJobName,
} from "@/lib/scheduler-constants";

/**
 * Format a minute count as a human-friendly label:
 *   5     → "5 minutes"
 *   60    → "1 hour"
 *   180   → "3 hours"
 *   1440  → "1 day"
 *   10080 → "7 days"
 */
function formatInterval(minutes: number): string {
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  if (minutes < 1440) {
    const hrs = minutes / 60;
    return `${hrs} hour${hrs === 1 ? "" : "s"}`;
  }
  const days = minutes / 1440;
  return `${days} day${days === 1 ? "" : "s"}`;
}

/**
 * Toggle + interval dropdown for a scheduled job. Saves on either
 * change — no separate "Save" button. The interval menu is
 * per-job (sitemap shows minutes, SEO shows days).
 *
 * Errors surface inline rather than getting swallowed.
 */
export function SchedulerJobControls({
  jobName,
  initialEnabled,
  initialIntervalMinutes,
}: {
  jobName: ScheduledJobName;
  initialEnabled: boolean;
  initialIntervalMinutes: ScheduledInterval;
}) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(initialEnabled);
  const [intervalMinutes, setIntervalMinutes] = useState<ScheduledInterval>(
    initialIntervalMinutes
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const intervalOptions = INTERVALS_FOR_JOB[jobName];

  async function save(next: {
    enabled: boolean;
    intervalMinutes: ScheduledInterval;
  }) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/scheduler/${jobName}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(next),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setError(body.error ?? `Save failed (${res.status})`);
        return;
      }
      router.refresh();
    } catch (e) {
      setError(`Network error: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  function toggleEnabled() {
    const next = !enabled;
    setEnabled(next);
    save({ enabled: next, intervalMinutes });
  }

  function changeInterval(v: number) {
    const parsed = intervalOptions.find((i) => i === v);
    if (!parsed) return;
    setIntervalMinutes(parsed);
    save({ enabled, intervalMinutes: parsed });
  }

  return (
    <div className="flex items-center gap-3 shrink-0">
      {error && (
        <span className="text-xs text-down" title={error}>
          {error.length > 60 ? `${error.slice(0, 60)}…` : error}
        </span>
      )}
      {busy && (
        <Loader2 size={14} className="animate-spin text-[color:var(--muted)]" />
      )}

      <label className="inline-flex items-center gap-2 text-sm">
        <span className="text-[color:var(--muted)]">Every</span>
        <select
          value={intervalMinutes}
          onChange={(e) => changeInterval(Number(e.target.value))}
          disabled={busy}
          className="rounded-md border bg-transparent px-2 py-1 text-sm disabled:opacity-60 focus:outline-none focus:ring-2 focus:ring-brand-500/30"
          aria-label="Schedule interval"
        >
          {intervalOptions.map((n) => (
            <option key={n} value={n}>
              {formatInterval(n)}
            </option>
          ))}
        </select>
      </label>

      {/* Toggle switch */}
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-label={enabled ? "Disable schedule" : "Enable schedule"}
        onClick={toggleEnabled}
        disabled={busy}
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-60 ${
          enabled ? "bg-brand-600" : "bg-[color:var(--bg)] border"
        }`}
      >
        <span
          aria-hidden="true"
          className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
            enabled ? "translate-x-6" : "translate-x-1"
          }`}
        />
      </button>
    </div>
  );
}
