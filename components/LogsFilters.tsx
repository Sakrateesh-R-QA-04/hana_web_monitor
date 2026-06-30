"use client";

import { useRouter, useSearchParams, usePathname } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { X } from "lucide-react";

/**
 * URL-driven filter controls for the Logs page. Filters live in the query
 * string (?status=DOWN&q=foo) so the server can apply them before paginating.
 *
 * - Status is a <select> that navigates immediately on change.
 * - Search is a debounced text input (250ms) so typing doesn't thrash the URL.
 * - Any filter change resets the page to 1.
 */
export function LogsFilters({ total }: { total: number }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [, startTransition] = useTransition();

  const initialQ = params.get("q") ?? "";
  const status = params.get("status") ?? "ALL";

  const [q, setQ] = useState(initialQ);

  // Debounce URL updates for the search input.
  useEffect(() => {
    if (q === initialQ) return;
    const handle = setTimeout(() => {
      const next = new URLSearchParams(params);
      if (q) next.set("q", q);
      else next.delete("q");
      next.delete("page");
      startTransition(() => {
        router.replace(`${pathname}?${next.toString()}`, { scroll: false });
      });
    }, 250);
    return () => clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  function setStatus(value: string) {
    const next = new URLSearchParams(params);
    if (value === "ALL") next.delete("status");
    else next.set("status", value);
    next.delete("page");
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  }

  function clearAll() {
    setQ("");
    router.replace(pathname, { scroll: false });
  }

  const hasActive = q !== "" || status !== "ALL";

  return (
    <div className="card flex flex-wrap items-center gap-2 p-3">
      <input
        placeholder="Filter by site name or route path…"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        className="flex-1 min-w-[200px] rounded-md border bg-transparent px-3 py-1.5 text-sm"
      />
      <select
        value={status}
        onChange={(e) => setStatus(e.target.value)}
        className="rounded-md border bg-transparent px-2 py-1.5 text-sm"
      >
        <option value="ALL">All statuses</option>
        <option value="UP">UP only</option>
        <option value="DOWN">DOWN only</option>
      </select>
      {hasActive && (
        <button
          onClick={clearAll}
          className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-sm hover:bg-[color:var(--bg)]"
          title="Clear all filters"
        >
          <X size={14} /> Clear
        </button>
      )}
      <span className="text-xs text-[color:var(--muted)] ml-auto">
        {total} {total === 1 ? "match" : "matches"}
      </span>
    </div>
  );
}
