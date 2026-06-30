"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Check, CircleAlert, X } from "lucide-react";
import { formatDistanceToNowStrict } from "date-fns";
import { HanaLoader } from "@/components/HanaLoader";
import type { SiteRedirectRow } from "@/services/siteRedirect";

/**
 * Pending + historic cross-domain redirects for a website.
 *
 * Server-fetches the rows via the parent page, then renders:
 *   * Any state='pending' rows at the top with an [Apply now] button.
 *     Clicking POSTs to /api/websites/:id/site-redirects/:rid/apply,
 *     which swaps base_url and triggers a sitemap re-sync.
 *   * A compact audit list of applied + cleared rows below.
 *
 * The card is hidden entirely when there's no redirect history — keeps
 * the website detail page uncluttered for the 99% of sites that never
 * move domains.
 */
export function SiteRedirects({
  websiteId,
  redirects,
  intervalMinutes,
}: {
  websiteId: string;
  redirects: SiteRedirectRow[];
  // The website's monitor cadence — drives the redirect-check
  // schedule and the "next check in N min" countdown text.
  intervalMinutes: number;
}) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  if (redirects.length === 0) return null;

  const pending = redirects.filter((r) => r.state === "pending");
  const resolved = redirects.filter((r) => r.state !== "pending");

  async function applyRedirect(id: number) {
    setBusyId(id);
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch(
        `/api/websites/${websiteId}/site-redirects/${id}/apply`,
        { method: "POST" }
      );
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Apply failed");
      const synced = body.sync
        ? ` · sitemap re-sync: ${body.sync.inserted ?? 0} new routes`
        : body.syncError
        ? ` · sitemap re-sync failed: ${body.syncError}`
        : "";
      setSuccess(`Applied → ${body.newBaseUrl}${synced}`);
      router.refresh();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="card p-3 text-sm">
      <div className="flex items-center gap-2">
        <CircleAlert
          size={16}
          className={pending.length > 0 ? "text-warn" : "text-[color:var(--muted)]"}
        />
        <span className="font-medium">Site redirects</span>
        <span className="ml-auto text-xs text-[color:var(--muted)]">
          {pending.length > 0
            ? `${pending.length} pending`
            : `${resolved.length} in history`}
        </span>
      </div>

      {pending.length > 0 && (
        <div className="mt-2 space-y-2">
          {pending.map((r) => (
            <div
              key={r.id}
              className="rounded-md border border-warn/30 bg-warn/5 p-2"
            >
              <div className="flex items-center gap-1.5 text-xs">
                <span className="break-all">{hostOf(r.old_base_url)}</span>
                <ArrowRight size={12} className="shrink-0" />
                <span className="break-all font-medium">
                  {hostOf(r.new_base_url)}
                </span>
                <span className="ml-auto whitespace-nowrap rounded-full border border-warn/30 bg-warn/10 px-1.5 py-0.5 text-warn">
                  HTTP {r.status_code}
                </span>
              </div>
              <div className="mt-1 text-xs text-[color:var(--muted)]">
                Confirmed {r.confirmation_count}/2 ·{" "}
                {formatDistanceToNowStrict(new Date(r.detected_at))} ago
                {r.confirmation_count >= 2
                  ? null
                  : (
                    <>
                      {" · "}
                      {nextCheckLabel(r.last_seen_at, intervalMinutes)}
                      {" · site frequency "}
                      {intervalMinutes} min
                    </>
                  )}
              </div>
              <div className="mt-2 flex items-center gap-2">
                <button
                  onClick={() => applyRedirect(r.id)}
                  disabled={busyId === r.id}
                  className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs hover:bg-[color:var(--bg)] disabled:opacity-60"
                >
                  {busyId === r.id ? (
                    <HanaLoader size={12} />
                  ) : (
                    <Check size={12} />
                  )}
                  {busyId === r.id ? "Applying…" : "Apply now"}
                </button>
                <span className="text-xs text-[color:var(--muted)]">
                  Swaps base_url & re-runs sitemap sync
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {error && (
        <div className="mt-2 rounded-md border border-down/30 bg-down/5 p-2 text-xs text-down">
          {error}
        </div>
      )}
      {success && (
        <div className="mt-2 rounded-md border border-up/30 bg-up/5 p-2 text-xs text-up">
          {success}
        </div>
      )}

      {resolved.length > 0 && (
        <div className="mt-3">
          <div className="mb-1 text-xs text-[color:var(--muted)]">History</div>
          <ul className="space-y-1 text-xs">
            {resolved.map((r) => (
              <li
                key={r.id}
                className="flex items-center gap-1.5 text-[color:var(--muted)]"
              >
                {r.state === "applied" ? (
                  <Check size={11} className="text-up shrink-0" />
                ) : (
                  <X size={11} className="text-[color:var(--muted)] shrink-0" />
                )}
                <span className="break-all">{hostOf(r.old_base_url)}</span>
                <ArrowRight size={10} className="shrink-0" />
                <span className="break-all">{hostOf(r.new_base_url)}</span>
                <span className="ml-auto whitespace-nowrap">
                  {r.state === "applied" ? "applied" : "cleared"}
                  {r.resolved_at
                    ? ` · ${formatDistanceToNowStrict(new Date(r.resolved_at))} ago`
                    : ""}
                  {r.state === "applied" && r.applied_by
                    ? ` · by ${r.applied_by}`
                    : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

// Display helper — show just the host (the full URL is on the rows
// anyway via title attr if we ever want to add hover). The audit log
// preserves the full URL.
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

// "next check in ~N min" or "check imminent" when the cadence boundary
// has already passed. Computed from last_seen_at + intervalMinutes;
// the same gate processSiteRedirect uses server-side.
function nextCheckLabel(lastSeenAt: string, intervalMinutes: number): string {
  const dueMs = new Date(lastSeenAt).getTime() + intervalMinutes * 60_000;
  const remainingMs = dueMs - Date.now();
  if (remainingMs <= 0) return "next check imminent";
  const remainingMin = Math.max(1, Math.round(remainingMs / 60_000));
  return `next check in ~${remainingMin} min`;
}
