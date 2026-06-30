"use client";

import {
  usePathname,
  useRouter,
  useSearchParams,
} from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { X } from "lucide-react";
import type { SeoSeverity } from "@/types/database";

/**
 * URL-driven filters for the SEO report page. Server reads the same params
 * and narrows the issues list before grouping them by category.
 *
 *   ?sev=fail,warn          - comma-separated severity filter
 *   ?cat=Meta+Tags,Links    - comma-separated category filter
 *   ?q=/pricing             - substring match on route path + title
 *
 * The audit selector (?audit=<id>) is preserved when filter params change.
 */
const SEVERITY_OPTS: Array<{ value: SeoSeverity; label: string; className: string }> = [
  { value: "fail", label: "Fail", className: "border-down/30 text-down" },
  { value: "warn", label: "Warn", className: "border-warn/30 text-warn" },
  {
    value: "manual",
    label: "Manual",
    className: "border-brand-500/30 text-brand-600",
  },
  { value: "info", label: "Info", className: "border-gray-500/30 text-gray-500" },
  { value: "pass", label: "Pass", className: "border-up/30 text-up" },
];

export function SeoReportFilters({
  categories,
  totalShown,
  totalAll,
}: {
  categories: string[];
  totalShown: number;
  totalAll: number;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [, startTransition] = useTransition();

  const sevActive = new Set(
    (params.get("sev") ?? "").split(",").filter(Boolean) as SeoSeverity[]
  );
  const catActive = new Set((params.get("cat") ?? "").split(",").filter(Boolean));

  const initialQ = params.get("q") ?? "";
  const [q, setQ] = useState(initialQ);

  useEffect(() => {
    if (q === initialQ) return;
    const h = setTimeout(() => {
      const next = new URLSearchParams(params);
      if (q) next.set("q", q);
      else next.delete("q");
      startTransition(() => {
        router.replace(`${pathname}?${next.toString()}`, { scroll: false });
      });
    }, 250);
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  function toggleMulti(key: "sev" | "cat", value: string) {
    const active = key === "sev" ? sevActive : catActive;
    const next = new URLSearchParams(params);
    const current = new Set(active);
    if (current.has(value)) current.delete(value);
    else current.add(value);
    if (current.size === 0) next.delete(key);
    else next.set(key, Array.from(current).join(","));
    startTransition(() => {
      router.replace(`${pathname}?${next.toString()}`, { scroll: false });
    });
  }

  function clearAll() {
    const next = new URLSearchParams();
    const audit = params.get("audit");
    if (audit) next.set("audit", audit);
    setQ("");
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  }

  const hasActive =
    sevActive.size > 0 || catActive.size > 0 || q.length > 0;

  return (
    <div className="card overflow-hidden">
      {/* Row 1 — severity pills */}
      <div className="px-3 py-2.5 flex flex-wrap items-center gap-2 border-b">
        <span className="text-[11px] uppercase tracking-wide text-[color:var(--muted)] min-w-[64px] font-medium">
          Severity
        </span>
        {SEVERITY_OPTS.map((opt) => {
          const on = sevActive.has(opt.value);
          return (
            <button
              key={opt.value}
              onClick={() => toggleMulti("sev", opt.value)}
              className={`rounded-full border px-2.5 py-0.5 text-xs font-medium transition ${opt.className} ${
                on
                  ? "bg-[color:var(--card)] ring-1 ring-brand-500/40"
                  : "opacity-55 hover:opacity-100"
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      {/* Row 2 — category pills */}
      {categories.length > 0 && (
        <div className="px-3 py-2.5 flex flex-wrap items-center gap-2 border-b">
          <span className="text-[11px] uppercase tracking-wide text-[color:var(--muted)] min-w-[64px] font-medium">
            Category
          </span>
          {categories.map((c) => {
            const on = catActive.has(c);
            return (
              <button
                key={c}
                onClick={() => toggleMulti("cat", c)}
                className={`rounded-full border px-2.5 py-0.5 text-xs transition ${
                  on
                    ? "bg-brand-50 dark:bg-brand-600/10 border-brand-500/40 text-brand-700 dark:text-brand-500 font-medium"
                    : "opacity-65 hover:opacity-100"
                }`}
              >
                {c}
              </button>
            );
          })}
        </div>
      )}

      {/* Row 3 — search + clear + counts */}
      <div className="px-3 py-2.5 flex flex-wrap items-center gap-2 bg-[color:var(--bg)]/50">
        <input
          placeholder="Search rule title, detail, or route path…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className="flex-1 min-w-[200px] rounded-md border bg-[color:var(--card)] px-3 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-brand-500/40"
        />
        {hasActive && (
          <button
            onClick={clearAll}
            className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-sm hover:bg-[color:var(--card)]"
          >
            <X size={14} /> Clear
          </button>
        )}
        <span className="text-xs text-[color:var(--muted)] whitespace-nowrap">
          {hasActive ? (
            <>
              <span className="font-semibold text-[color:var(--fg)]">
                {totalShown.toLocaleString()}
              </span>{" "}
              of {totalAll.toLocaleString()} issues
            </>
          ) : (
            <>
              <span className="font-semibold text-[color:var(--fg)]">
                {totalAll.toLocaleString()}
              </span>{" "}
              issues
            </>
          )}
        </span>
      </div>
    </div>
  );
}
