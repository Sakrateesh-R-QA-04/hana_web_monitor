import { formatDistanceToNowStrict } from "date-fns";
import { CheckCircle2, AlertTriangle, Clock, PauseCircle } from "lucide-react";
import type { Website } from "@/types/database";

/**
 * Compact status card describing the auto-sync state of a website's
 * sitemap. Lives near the "Sync sitemap" button on the detail page so
 * the user can see at a glance:
 *   - Whether auto-sync is on
 *   - When the last poll happened
 *   - What changed last (added / deactivated / reactivated)
 *   - Any current error
 *
 * Pure presentational; reads only from the website row.
 */
export function SitemapSyncStatus({ website }: { website: Website }) {
  const auto = website.sitemap_auto_sync;
  const last = website.last_synced_at;
  const status = website.sitemap_last_status;
  const err = website.sitemap_last_error;
  // Migration 010 moved the full diff arrays to dbo.hwm_sitemap_diffs; this
  // card only ever rendered counts, so we read them from the narrow
  // summary column on the website row.
  const summary = website.sitemap_last_diff_summary;

  const lastLabel = last
    ? `${formatDistanceToNowStrict(new Date(last))} ago`
    : "never";

  const Icon = !auto
    ? PauseCircle
    : status === "error"
      ? AlertTriangle
      : status === "ok"
        ? CheckCircle2
        : Clock;

  const tone = !auto
    ? "text-[color:var(--muted)]"
    : status === "error"
      ? "text-down"
      : status === "ok"
        ? "text-up"
        : "text-[color:var(--muted)]";

  const headline = !auto
    ? "Auto-sync paused"
    : status === "error"
      ? "Last sync failed"
      : status === "ok"
        ? "Sitemap updated"
        : status === "unchanged"
          ? "Sitemap unchanged"
          : "Awaiting first sync";

  const intervalLabel = auto
    ? `every ${website.sitemap_sync_interval_hours}h`
    : "off";

  const added = summary?.added ?? 0;
  const deactivated = summary?.deactivated ?? 0;
  const reactivated = summary?.reactivated ?? 0;
  const showDiff = (added | deactivated | reactivated) > 0;

  return (
    <div className="card p-3 text-sm">
      <div className="flex items-center gap-2">
        <Icon size={16} className={tone} />
        <span className="font-medium">{headline}</span>
        <span className="ml-auto text-xs text-[color:var(--muted)]">
          {intervalLabel}
        </span>
      </div>

      <div className="mt-1 text-xs text-[color:var(--muted)]">
        Last checked {lastLabel}
        {website.sitemap_url ? (
          <>
            {" · "}
            <a
              href={website.sitemap_url}
              target="_blank"
              rel="noreferrer"
              className="hover:underline break-all"
            >
              {website.sitemap_url.replace(/^https?:\/\//, "")}
            </a>
          </>
        ) : null}
      </div>

      {showDiff && (
        <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
          {added > 0 && (
            <span className="rounded-full border border-up/30 bg-up/10 px-2 py-0.5 text-up">
              + {added} new
            </span>
          )}
          {deactivated > 0 && (
            <span className="rounded-full border border-warn/30 bg-warn/10 px-2 py-0.5 text-warn">
              − {deactivated} dropped
            </span>
          )}
          {reactivated > 0 && (
            <span className="rounded-full border bg-[color:var(--bg)] px-2 py-0.5 text-[color:var(--muted)]">
              ↺ {reactivated} reactivated
            </span>
          )}
        </div>
      )}

      {err && (
        <div className="mt-2 rounded-md border border-down/30 bg-down/5 p-2 text-xs text-down">
          {err}
        </div>
      )}
    </div>
  );
}
