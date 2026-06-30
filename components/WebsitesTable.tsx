"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { format } from "date-fns";
import {
  Search,
  X,
  ChevronLeft,
  ChevronRight,
  AlertTriangle,
} from "lucide-react";
import { LoadingLink } from "@/components/LoadingLink";
import { WebsiteActions } from "@/components/WebsiteActions";
import { formatMs, formatPercent } from "@/lib/utils";
import type { Website, WebsiteUptimeStats } from "@/types/database";

const PAGE_SIZE = 50;

/**
 * Searchable websites table.
 *
 * Behaviour-wise this is a drop-in replacement for the inline table that
 * used to live in app/dashboard/websites/page.tsx. The only addition is
 * the search input above the table — query is matched substring-wise
 * (case-insensitive) against name AND base_url so users can find a
 * site by either label.
 *
 * All existing functionality is preserved untouched:
 *   - Sort order computed on the server (sites with DOWN routes float
 *     to the top, ties broken by name) is respected as-is.
 *   - Stats / last-checked / last-synced cells render identically.
 *   - WebsiteActions (edit / pause / delete) still works per row.
 *
 * Filter is purely client-side because the websites table is bounded
 * to dozens of rows in practice — no server round-trip needed.
 */
export type WebsitesTableRow = {
  website: Website;
  stats: WebsiteUptimeStats | undefined;
  /** Most recent route.last_checked_at across this site's routes. */
  lastChecked: string | undefined;
};

export function WebsitesTable({ rows }: { rows: WebsitesTableRow[] }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  // Status filter driven by the URL. Today only `filter=down` is set —
  // by the dashboard's Down stat card click-through. URL is the source
  // of truth so the back button restores the filtered view naturally.
  const statusFilter = searchParams.get("filter");
  const downOnly = statusFilter === "down";

  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let result = rows;
    if (downOnly) {
      // "Down" here matches the dashboard's withDown count — sites with
      // at least one active DOWN route (routes_down > 0). Same definition
      // used in app/dashboard/page.tsx so the count is consistent.
      result = result.filter(
        (r) => Number(r.stats?.routes_down ?? 0) > 0
      );
    }
    if (q) {
      result = result.filter(({ website }) => {
        return (
          website.name.toLowerCase().includes(q) ||
          website.base_url.toLowerCase().includes(q)
        );
      });
    }
    return result;
  }, [rows, query, downOnly]);

  // Reset to page 1 whenever the filter changes — otherwise users on
  // page 8 of one search type a new query and see "no results" because
  // there are only 3 pages of matches.
  useEffect(() => {
    setPage(1);
  }, [query, downOnly]);

  function clearDownFilter() {
    // Drop only the `filter` param; preserve any other params (search
    // ?, etc) if they're ever added later.
    const next = new URLSearchParams(searchParams.toString());
    next.delete("filter");
    const qs = next.toString();
    router.replace(qs ? `/dashboard/websites?${qs}` : "/dashboard/websites");
  }

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const visible = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filtered.slice(start, start + PAGE_SIZE);
  }, [filtered, safePage]);

  return (
    <div className="space-y-3">
      {/* Search bar */}
      <div className="flex items-center gap-2">
        <div className="relative flex-1 max-w-md">
          <Search
            size={14}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-[color:var(--muted)] pointer-events-none"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search websites by name or URL…"
            aria-label="Search websites"
            className="w-full rounded-md border bg-transparent pl-8 pr-8 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-600/40"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear search"
              title="Clear"
              className="absolute right-2 top-1/2 -translate-y-1/2 h-5 w-5 grid place-items-center rounded-sm text-[color:var(--muted)] hover:bg-[color:var(--bg)]"
            >
              <X size={12} />
            </button>
          )}
        </div>
        {downOnly && (
          <button
            type="button"
            onClick={clearDownFilter}
            aria-label="Clear DOWN filter"
            title="Clear filter — show all sites"
            className="inline-flex items-center gap-1.5 rounded-full border border-down/30 bg-down/10 px-2.5 py-1 text-xs text-down hover:bg-down/15"
          >
            <AlertTriangle size={12} />
            Showing only sites with active issues
            <X size={12} />
          </button>
        )}
        <span className="text-xs text-[color:var(--muted)] tabular-nums">
          {query || downOnly
            ? `${filtered.length} of ${rows.length}`
            : `${rows.length} ${rows.length === 1 ? "site" : "sites"}`}
        </span>
      </div>

      {/* Table — identical structure to the original server-rendered version */}
      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-xs text-[color:var(--muted)]">
            <tr className="text-left">
              <th className="px-3 py-2 font-medium">Name</th>
              <th className="px-3 py-2 font-medium">Base URL</th>
              <th className="px-3 py-2 font-medium">Routes</th>
              <th className="px-3 py-2 font-medium">Interval</th>
              <th className="px-3 py-2 font-medium">Uptime 24h</th>
              <th className="px-3 py-2 font-medium">Avg response</th>
              <th className="px-3 py-2 font-medium">Last checked</th>
              <th className="px-3 py-2 font-medium">Last synced</th>
              <th className="px-3 py-2 font-medium text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {visible.map(({ website: w, stats: s, lastChecked }) => {
              const down = Number(s?.routes_down ?? 0);
              const count = Number(s?.route_count ?? 0);
              return (
                <tr
                  key={w.id}
                  className={`border-t ${down > 0 ? "bg-down/5" : ""}`}
                >
                  <td className="px-3 py-2">
                    <LoadingLink
                      href={`/dashboard/websites/${w.id}`}
                      className="font-medium hover:underline"
                    >
                      {w.name}
                    </LoadingLink>
                    {!w.is_active && (
                      <span className="ml-2 rounded-full bg-warn/10 text-warn border border-warn/30 px-2 py-0.5 text-[10px]">
                        PAUSED
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 truncate max-w-[220px] text-[color:var(--muted)]">
                    <a
                      href={w.base_url}
                      target="_blank"
                      rel="noreferrer"
                      className="hover:underline"
                    >
                      {w.base_url}
                    </a>
                  </td>
                  <td className="px-3 py-2">
                    <span
                      className={down > 0 ? "text-down font-medium" : "text-up"}
                    >
                      {count - down}/{count} up
                    </span>
                  </td>
                  <td className="px-3 py-2">{w.interval_minutes} min</td>
                  <td className="px-3 py-2">{formatPercent(s?.uptime_24h)}</td>
                  <td className="px-3 py-2">
                    {formatMs(s?.avg_response_ms_24h)}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {lastChecked
                      ? format(new Date(lastChecked), "MMM d, HH:mm:ss")
                      : "—"}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap text-[color:var(--muted)]">
                    {w.last_synced_at
                      ? format(new Date(w.last_synced_at), "MMM d, HH:mm")
                      : "—"}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <WebsiteActions website={w} />
                  </td>
                </tr>
              );
            })}
            {/* Empty states — separate messages for "no sites at all" vs "no matches". */}
            {rows.length === 0 && (
              <tr>
                <td
                  colSpan={9}
                  className="px-3 py-10 text-center text-[color:var(--muted)]"
                >
                  No websites yet. Click &quot;Add website&quot; above to start
                  monitoring.
                </td>
              </tr>
            )}
            {rows.length > 0 && filtered.length === 0 && (
              <tr>
                <td
                  colSpan={9}
                  className="px-3 py-10 text-center text-[color:var(--muted)]"
                >
                  {downOnly && !query ? (
                    <>No sites are currently DOWN — everything looks healthy.</>
                  ) : downOnly && query ? (
                    <>
                      No DOWN sites match{" "}
                      <span className="font-mono text-xs">
                        &quot;{query}&quot;
                      </span>
                      .
                    </>
                  ) : (
                    <>
                      No websites match{" "}
                      <span className="font-mono text-xs">
                        &quot;{query}&quot;
                      </span>
                      .
                    </>
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination — appears only when there's more than one page of
          matches. Buttons are disabled at the boundaries so keyboard
          tabbing doesn't land on a no-op. Status string in the middle
          tells the user where they are. */}
      {totalPages > 1 && (
        <div className="card flex items-center justify-between px-3 py-2">
          <button
            type="button"
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={safePage === 1}
            className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs hover:bg-[color:var(--bg)] disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <ChevronLeft size={12} /> Prev
          </button>
          <span className="text-xs text-[color:var(--muted)] tabular-nums">
            Page {safePage} of {totalPages} · {filtered.length}{" "}
            {filtered.length === 1 ? "site" : "sites"}
            {query ? " matching" : ""}
          </span>
          <button
            type="button"
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            disabled={safePage === totalPages}
            className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs hover:bg-[color:var(--bg)] disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Next <ChevronRight size={12} />
          </button>
        </div>
      )}
    </div>
  );
}
