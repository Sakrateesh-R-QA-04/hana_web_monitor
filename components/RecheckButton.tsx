"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { RefreshCw, CheckCircle2 } from "lucide-react";
import { HanaLoader } from "@/components/HanaLoader";

/**
 * "Re-check now" — forces every active route on this site to be top of
 * the next monitor sweep by resetting last_checked_at to NULL via
 * POST /api/websites/[id]/recheck.
 *
 * Use cases:
 *   1. The dashboard flagged the site as STALE and the user wants to
 *      catch it back up without waiting for the natural sweep cadence.
 *   2. Right after un-pausing a long-paused site so its dashboard tile
 *      reflects current state quickly instead of yesterday's data.
 *   3. After fixing an outage on the upstream site — get the
 *      RECOVERED alerts to fire ASAP rather than waiting up to
 *      `interval_minutes` for the next scheduled check.
 *
 * Result is observable in the dashboard within ~60s (one monitor tick).
 */
export function RecheckButton({ websiteId }: { websiteId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function onClick() {
    setBusy(true);
    setDone(null);
    setErr(null);
    try {
      const res = await fetch(`/api/websites/${websiteId}/recheck`, {
        method: "POST",
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? "Re-check failed");
      setDone(body.message ?? "Queued for re-check.");
      router.refresh();
      // Auto-clear the success message after a few seconds.
      setTimeout(() => setDone(null), 6_000);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "Re-check failed";
      setErr(msg);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <button
        type="button"
        onClick={onClick}
        disabled={busy}
        title="Force every active route on this site to be re-checked at the next monitor sweep (within 60 seconds)."
        className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-[color:var(--bg)] disabled:opacity-60"
      >
        {busy ? <HanaLoader size={14} /> : <RefreshCw size={14} />}
        {busy ? "Queueing…" : "Re-check now"}
      </button>
      {done && (
        <span className="text-xs text-up inline-flex items-center gap-1">
          <CheckCircle2 size={12} /> {done}
        </span>
      )}
      {err && <span className="text-xs text-down">{err}</span>}
    </div>
  );
}
