import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";

export interface PaginationProps {
  /** 1-based current page */
  page: number;
  pageSize: number;
  total: number;
  /** Base path (e.g. "/dashboard/logs") */
  basePath: string;
  /** Extra URL params to preserve. */
  params?: Record<string, string | undefined>;
}

function buildHref(basePath: string, page: number, params?: Record<string, string | undefined>) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v) qs.set(k, v);
  }
  qs.set("page", String(page));
  return `${basePath}?${qs.toString()}`;
}

export function Pagination({ page, pageSize, total, basePath, params }: PaginationProps) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) {
    return (
      <div className="px-3 py-2 text-xs text-[color:var(--muted)] border-t">
        {total} total
      </div>
    );
  }

  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  const hasPrev = page > 1;
  const hasNext = page < totalPages;

  const linkClass =
    "inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-sm hover:bg-[color:var(--bg)]";
  const disabledClass =
    "inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-sm opacity-40 cursor-not-allowed";

  return (
    <div className="flex items-center justify-between px-3 py-2 border-t text-xs">
      <span className="text-[color:var(--muted)]">
        {from}–{to} of {total}
      </span>
      <div className="flex items-center gap-1">
        {hasPrev ? (
          <Link href={buildHref(basePath, page - 1, params)} className={linkClass}>
            <ChevronLeft size={14} /> Prev
          </Link>
        ) : (
          <span className={disabledClass}>
            <ChevronLeft size={14} /> Prev
          </span>
        )}
        <span className="px-2 text-[color:var(--muted)]">
          Page {page} / {totalPages}
        </span>
        {hasNext ? (
          <Link href={buildHref(basePath, page + 1, params)} className={linkClass}>
            Next <ChevronRight size={14} />
          </Link>
        ) : (
          <span className={disabledClass}>
            Next <ChevronRight size={14} />
          </span>
        )}
      </div>
    </div>
  );
}
