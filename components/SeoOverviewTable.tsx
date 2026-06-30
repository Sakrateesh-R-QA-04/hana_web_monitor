"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Minus,
  Search,
  TrendingDown,
  TrendingUp,
  X,
} from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import type { SeoOverviewRow } from "@/services/seoData";

/**
 * Cross-site SEO leaderboard — sortable, searchable, paginated.
 *
 *   • Search box filters by website name OR base URL (case-insensitive).
 *   • Sort cycles per column header; default is `score asc` (worst-first
 *     surfaces problems).
 *   • Page-size dropdown 10/25/50/all; pagination preserved when only
 *     a single page exists (just hides the prev/next controls).
 *   • Never-audited sites always sink to the bottom so they don't
 *     dominate the top with placeholder values.
 *
 * Per-row link goes to the existing /dashboard/websites/[id]/seo
 * page for the full audit detail.
 */

type SortKey =
  | "website_name"
  | "score"
  | "pages_scanned"
  | "fail_count"
  | "warn_count"
  | "pass_count"
  | "finished_at";

type SortDir = "asc" | "desc";

interface Props {
  rows: SeoOverviewRow[];
}

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;
type PageSize = (typeof PAGE_SIZE_OPTIONS)[number] | "all";

// ── Visual helpers ────────────────────────────────────────────────────

function scoreTextColor(score: number | null): string {
  if (score == null) return "text-[color:var(--muted)]";
  if (score >= 90) return "text-up";
  if (score >= 70) return "text-warn";
  return "text-down";
}

function scoreBg(score: number | null): string {
  if (score == null) return "bg-[color:var(--bg)] border-[color:var(--bdr)]";
  if (score >= 90) return "bg-up/10 border-up/30";
  if (score >= 70) return "bg-warn/10 border-warn/30";
  return "bg-down/10 border-down/30";
}

function scoreBarColor(score: number | null): string {
  if (score == null) return "bg-[color:var(--muted)]";
  if (score >= 90) return "bg-up";
  if (score >= 70) return "bg-warn";
  return "bg-down";
}

function TrendBadge({
  score,
  previous,
}: {
  score: number | null;
  previous: number | null;
}) {
  if (score == null || previous == null) {
    return (
      <span
        className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-[color:var(--bg)] text-[color:var(--muted)]"
        title="No previous audit to compare against"
      >
        <Minus size={12} />
      </span>
    );
  }
  const delta = score - previous;
  if (delta === 0) {
    return (
      <span
        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-[color:var(--bg)] text-[color:var(--muted)] text-xs"
        title={`Unchanged from previous audit (score ${previous})`}
      >
        <Minus size={11} /> 0
      </span>
    );
  }
  if (delta > 0) {
    return (
      <span
        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-up/10 text-up text-xs font-semibold"
        title={`Up ${delta} pts from previous audit (was ${previous})`}
      >
        <TrendingUp size={11} /> +{delta}
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-down/10 text-down text-xs font-semibold"
      title={`Down ${Math.abs(delta)} pts from previous audit (was ${previous})`}
    >
      <TrendingDown size={11} /> {delta}
    </span>
  );
}

function ScoreCell({ score }: { score: number | null }) {
  if (score == null) {
    return (
      <div className="flex flex-col items-end gap-1">
        <span className="text-[color:var(--muted)] text-lg font-medium">—</span>
        <span className="text-[10px] text-[color:var(--muted)] uppercase tracking-wider">
          not audited
        </span>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-end gap-1.5">
      <span
        className={`inline-flex items-center justify-center rounded-md border font-bold text-base w-12 h-9 ${scoreBg(
          score
        )} ${scoreTextColor(score)}`}
      >
        {score}
      </span>
      <div className="w-16 h-1 rounded-full bg-[color:var(--bg)] overflow-hidden">
        <div
          className={`h-full ${scoreBarColor(score)} transition-all`}
          style={{ width: `${Math.max(0, Math.min(100, score))}%` }}
        />
      </div>
    </div>
  );
}

function IssueChip({
  count,
  variant,
  href,
}: {
  count: number;
  variant: "fail" | "warn" | "pass";
  href: string | null;
}) {
  const styles = {
    fail: {
      empty: "bg-[color:var(--bg)] text-[color:var(--muted)] border-[color:var(--bdr)]",
      hasValue: "bg-down/10 text-down border-down/30 hover:bg-down/20",
    },
    warn: {
      empty: "bg-[color:var(--bg)] text-[color:var(--muted)] border-[color:var(--bdr)]",
      hasValue: "bg-warn/10 text-warn border-warn/30 hover:bg-warn/20",
    },
    pass: {
      empty: "bg-[color:var(--bg)] text-[color:var(--muted)] border-[color:var(--bdr)]",
      hasValue: "bg-up/10 text-up border-up/30",
    },
  }[variant];

  const cls = `inline-flex items-center justify-center min-w-[2.25rem] px-2 py-0.5 rounded-md border text-sm font-semibold tabular-nums ${
    count > 0 ? styles.hasValue : styles.empty
  }`;

  if (count > 0 && href && variant !== "pass") {
    return (
      <Link href={href} className={cls}>
        {count}
      </Link>
    );
  }
  return <span className={cls}>{count}</span>;
}

// ── Component ─────────────────────────────────────────────────────────

export function SeoOverviewTable({ rows }: Props) {
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("score");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [pageSize, setPageSize] = useState<PageSize>(10);
  const [page, setPage] = useState(1);

  // Reset to page 1 whenever the filter / page-size changes.
  useEffect(() => {
    setPage(1);
  }, [search, pageSize, sortKey, sortDir]);

  // 1. Filter
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.website_name.toLowerCase().includes(q) ||
        r.base_url.toLowerCase().includes(q)
    );
  }, [rows, search]);

  // 2. Sort
  const sorted = useMemo(() => {
    const copy = [...filtered];
    copy.sort((a, b) => {
      // Always sink never-audited sites to the bottom.
      const aNever = a.score == null;
      const bNever = b.score == null;
      if (aNever && bNever) return a.website_name.localeCompare(b.website_name);
      if (aNever) return 1;
      if (bNever) return -1;

      let cmp = 0;
      const av = a[sortKey];
      const bv = b[sortKey];
      if (typeof av === "number" && typeof bv === "number") {
        cmp = av - bv;
      } else if (typeof av === "string" && typeof bv === "string") {
        cmp = av.localeCompare(bv);
      } else if (av == null && bv == null) {
        cmp = 0;
      } else if (av == null) {
        cmp = 1;
      } else if (bv == null) {
        cmp = -1;
      }
      return sortDir === "asc" ? cmp : -cmp;
    });
    return copy;
  }, [filtered, sortKey, sortDir]);

  // 3. Paginate
  const total = sorted.length;
  const effectivePageSize = pageSize === "all" ? Math.max(total, 1) : pageSize;
  const totalPages = Math.max(1, Math.ceil(total / effectivePageSize));
  const safePage = Math.min(page, totalPages);
  const from = total === 0 ? 0 : (safePage - 1) * effectivePageSize + 1;
  const to = Math.min(total, safePage * effectivePageSize);
  const paged = sorted.slice(
    (safePage - 1) * effectivePageSize,
    safePage * effectivePageSize
  );

  function clickHeader(key: SortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(
        key === "website_name" || key === "score" ? "asc" : "desc"
      );
    }
  }

  // Aggregates across the FULL data set (not the page) so chips reflect
  // overall fleet health.
  const totals = useMemo(() => {
    const audited = rows.filter((r) => r.score != null);
    const avg =
      audited.length === 0
        ? null
        : Math.round(
            audited.reduce((acc, r) => acc + (r.score ?? 0), 0) /
              audited.length
          );
    return {
      sites: rows.length,
      audited: audited.length,
      avg,
      fail: rows.reduce((acc, r) => acc + r.fail_count, 0),
      warn: rows.reduce((acc, r) => acc + r.warn_count, 0),
      pass: rows.reduce((acc, r) => acc + r.pass_count, 0),
    };
  }, [rows]);

  // ── Sortable header cell ────────────────────────────────────────────
  function SortableTh({
    label,
    sortKey: key,
    align = "left",
    className = "",
  }: {
    label: string;
    sortKey: SortKey;
    align?: "left" | "right";
    className?: string;
  }) {
    const active = sortKey === key;
    const Icon = active ? (sortDir === "asc" ? ArrowUp : ArrowDown) : ArrowUpDown;
    return (
      <th
        className={`px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[color:var(--muted)] ${
          align === "right" ? "text-right" : "text-left"
        } ${className}`}
      >
        <button
          onClick={() => clickHeader(key)}
          className={`inline-flex items-center gap-1.5 transition-colors ${
            active ? "text-[color:var(--fg)]" : "hover:text-[color:var(--fg)]"
          } ${align === "right" ? "flex-row-reverse" : ""}`}
        >
          <span>{label}</span>
          <Icon
            size={12}
            className={active ? "opacity-90" : "opacity-50"}
          />
        </button>
      </th>
    );
  }

  // ── Empty / no-data states ──────────────────────────────────────────
  if (rows.length === 0) {
    return (
      <div className="card p-12 text-center">
        <Search size={36} className="mx-auto text-[color:var(--muted)] mb-3" />
        <p className="text-sm text-[color:var(--muted)]">
          No active websites yet. Add one from{" "}
          <Link
            href="/dashboard/websites"
            className="text-brand-600 hover:underline"
          >
            Websites
          </Link>{" "}
          to start auditing.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* ── Summary chips ──────────────────────────────────────────── */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        <div className="card px-3 py-2.5">
          <div className="text-[10px] uppercase tracking-wider text-[color:var(--muted)] font-semibold">
            Sites
          </div>
          <div className="mt-0.5 flex items-baseline gap-1">
            <span className="text-xl font-semibold">{totals.sites}</span>
            <span className="text-xs text-[color:var(--muted)]">active</span>
          </div>
        </div>
        <div className="card px-3 py-2.5">
          <div className="text-[10px] uppercase tracking-wider text-[color:var(--muted)] font-semibold">
            Audited
          </div>
          <div className="mt-0.5 flex items-baseline gap-1">
            <span className="text-xl font-semibold">{totals.audited}</span>
            <span className="text-xs text-[color:var(--muted)]">
              / {totals.sites}
            </span>
          </div>
        </div>
        <div className="card px-3 py-2.5">
          <div className="text-[10px] uppercase tracking-wider text-[color:var(--muted)] font-semibold">
            Avg score
          </div>
          <div className="mt-0.5 flex items-baseline gap-1">
            {totals.avg == null ? (
              <span className="text-xl font-semibold text-[color:var(--muted)]">
                —
              </span>
            ) : (
              <>
                <span
                  className={`text-xl font-semibold ${scoreTextColor(
                    totals.avg
                  )}`}
                >
                  {totals.avg}
                </span>
                <span className="text-xs text-[color:var(--muted)]">/ 100</span>
              </>
            )}
          </div>
        </div>
        <div className="card px-3 py-2.5">
          <div className="text-[10px] uppercase tracking-wider text-[color:var(--muted)] font-semibold">
            Open issues
          </div>
          <div className="mt-0.5 flex items-baseline gap-2 text-sm font-semibold">
            <span className="text-down">{totals.fail}</span>
            <span className="text-[color:var(--muted)] font-normal text-xs">
              fail
            </span>
            <span className="text-warn">{totals.warn}</span>
            <span className="text-[color:var(--muted)] font-normal text-xs">
              warn
            </span>
          </div>
        </div>
      </div>

      {/* ── Toolbar: search + page-size ───────────────────────────── */}
      <div className="flex flex-wrap items-center gap-2 justify-between">
        <div className="relative flex-1 max-w-sm min-w-[16rem]">
          <Search
            size={14}
            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[color:var(--muted)] pointer-events-none"
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by website name or URL…"
            className="w-full rounded-md border bg-transparent pl-8 pr-8 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500/30"
          />
          {search && (
            <button
              onClick={() => setSearch("")}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-[color:var(--muted)] hover:text-[color:var(--fg)]"
            >
              <X size={14} />
            </button>
          )}
        </div>
        <div className="flex items-center gap-2 text-xs">
          <label htmlFor="page-size" className="text-[color:var(--muted)]">
            Rows per page:
          </label>
          <select
            id="page-size"
            value={String(pageSize)}
            onChange={(e) => {
              const v = e.target.value;
              setPageSize(v === "all" ? "all" : (Number(v) as PageSize));
            }}
            className="rounded-md border bg-transparent px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500/30"
          >
            {PAGE_SIZE_OPTIONS.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
            <option value="all">All</option>
          </select>
        </div>
      </div>

      {/* ── Table ────────────────────────────────────────────────── */}
      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-[color:var(--bg)] border-b">
              <tr>
                <SortableTh label="Website" sortKey="website_name" />
                <SortableTh label="Score" sortKey="score" align="right" />
                <th className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[color:var(--muted)] text-right">
                  Trend
                </th>
                <SortableTh
                  label="Pages"
                  sortKey="pages_scanned"
                  align="right"
                />
                <SortableTh
                  label="Fails"
                  sortKey="fail_count"
                  align="right"
                />
                <SortableTh
                  label="Warns"
                  sortKey="warn_count"
                  align="right"
                />
                <SortableTh
                  label="Passes"
                  sortKey="pass_count"
                  align="right"
                />
                <SortableTh
                  label="Last audit"
                  sortKey="finished_at"
                />
                <th className="px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[color:var(--muted)] text-right">
                  Report
                </th>
              </tr>
            </thead>
            <tbody>
              {paged.length === 0 ? (
                <tr>
                  <td
                    colSpan={9}
                    className="px-4 py-12 text-center text-sm text-[color:var(--muted)]"
                  >
                    <Search
                      size={24}
                      className="mx-auto mb-2 opacity-50"
                    />
                    No websites match &ldquo;{search}&rdquo;.
                  </td>
                </tr>
              ) : (
                paged.map((r) => (
                  <tr
                    key={r.website_id}
                    className="border-t hover:bg-[color:var(--bg)] transition-colors"
                  >
                    {/* Website */}
                    <td className="px-4 py-3 align-middle">
                      <div className="flex items-center gap-2 min-w-0">
                        <Link
                          href={`/dashboard/websites/${r.website_id}/seo${
                            r.audit_id ? `?audit=${r.audit_id}` : ""
                          }`}
                          className="font-medium hover:underline truncate"
                        >
                          {r.website_name}
                        </Link>
                        {r.target_environment === "staging" && (
                          <span className="inline-flex shrink-0 items-center rounded-full border bg-warn/10 text-warn border-warn/30 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider">
                            staging
                          </span>
                        )}
                        {r.target_environment === "live" && (
                          <span className="inline-flex shrink-0 items-center rounded-full border bg-brand-500/10 text-brand-600 border-brand-500/30 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider">
                            live
                          </span>
                        )}
                      </div>
                      <a
                        href={r.base_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs text-[color:var(--muted)] hover:underline truncate block max-w-md mt-0.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {r.base_url}
                      </a>
                    </td>

                    {/* Score */}
                    <td className="px-4 py-3 align-middle">
                      <div className="flex justify-end">
                        <ScoreCell score={r.score} />
                      </div>
                    </td>

                    {/* Trend */}
                    <td className="px-4 py-3 text-right align-middle">
                      <div className="flex justify-end">
                        <TrendBadge
                          score={r.score}
                          previous={r.previous_score}
                        />
                      </div>
                    </td>

                    {/* Pages */}
                    <td className="px-4 py-3 text-right align-middle tabular-nums text-[color:var(--muted)]">
                      {r.pages_scanned ?? "—"}
                    </td>

                    {/* Fail count */}
                    <td className="px-4 py-3 text-right align-middle">
                      <div className="flex justify-end">
                        <IssueChip
                          count={r.fail_count}
                          variant="fail"
                          href={
                            r.audit_id
                              ? `/dashboard/websites/${r.website_id}/seo?audit=${r.audit_id}&sev=fail`
                              : null
                          }
                        />
                      </div>
                    </td>

                    {/* Warn count */}
                    <td className="px-4 py-3 text-right align-middle">
                      <div className="flex justify-end">
                        <IssueChip
                          count={r.warn_count}
                          variant="warn"
                          href={
                            r.audit_id
                              ? `/dashboard/websites/${r.website_id}/seo?audit=${r.audit_id}&sev=warn`
                              : null
                          }
                        />
                      </div>
                    </td>

                    {/* Pass count */}
                    <td className="px-4 py-3 text-right align-middle">
                      <div className="flex justify-end">
                        <IssueChip
                          count={r.pass_count}
                          variant="pass"
                          href={null}
                        />
                      </div>
                    </td>

                    {/* Last audit */}
                    <td className="px-4 py-3 align-middle">
                      {r.finished_at ? (
                        <span
                          className="text-xs text-[color:var(--muted)]"
                          title={r.finished_at}
                        >
                          {formatDistanceToNow(new Date(r.finished_at), {
                            addSuffix: true,
                          })}
                        </span>
                      ) : (
                        <span className="text-xs text-[color:var(--muted)] italic">
                          Never audited
                        </span>
                      )}
                    </td>

                    {/* Action */}
                    <td className="px-4 py-3 text-right align-middle">
                      <Link
                        href={`/dashboard/websites/${r.website_id}/seo${
                          r.audit_id ? `?audit=${r.audit_id}` : ""
                        }`}
                        className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs hover:bg-[color:var(--bg)] hover:border-brand-500/40 transition-colors text-brand-600"
                      >
                        View
                      </Link>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* ── Pagination footer ────────────────────────────────── */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-t bg-[color:var(--bg)] text-xs">
          <span className="text-[color:var(--muted)]">
            {total === 0
              ? "No results"
              : `${from}–${to} of ${total}${
                  search ? ` (filtered from ${rows.length})` : ""
                }`}
          </span>
          {totalPages > 1 && (
            <div className="flex items-center gap-1">
              <button
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={safePage <= 1}
                className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 hover:bg-[color:var(--bg)] disabled:opacity-40 disabled:cursor-not-allowed"
                aria-label="Previous page"
              >
                <ChevronLeft size={14} /> Prev
              </button>
              <span className="px-2 text-[color:var(--muted)] tabular-nums">
                Page {safePage} / {totalPages}
              </span>
              <button
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={safePage >= totalPages}
                className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 hover:bg-[color:var(--bg)] disabled:opacity-40 disabled:cursor-not-allowed"
                aria-label="Next page"
              >
                Next <ChevronRight size={14} />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
