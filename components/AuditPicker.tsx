import Link from "next/link";
import { format } from "date-fns";
import type { SeoAudit } from "@/types/database";

/**
 * Dropdown-like selector showing the last 3 audits for a site.
 * Highlights the currently-selected one; other audits are links.
 */
export function AuditPicker({
  websiteId,
  audits,
  selectedId,
}: {
  websiteId: string;
  audits: SeoAudit[];
  selectedId: string | null;
}) {
  if (audits.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-[color:var(--muted)]">History:</span>
      {audits.map((a) => {
        const isSelected = a.id === selectedId;
        const statusLabel =
          a.status === "done"
            ? `score ${a.score ?? "—"}`
            : a.status === "running"
              ? "running"
              : "failed";
        const cls = isSelected
          ? "bg-brand-50 dark:bg-brand-600/10 border-brand-500/40 text-brand-700 dark:text-brand-500"
          : "hover:bg-[color:var(--bg)]";
        const envLabel =
          a.target_environment === "staging" ? " · staging" : "";
        const label = `${format(new Date(a.started_at), "MMM d, HH:mm")}${envLabel} · ${statusLabel}`;
        return isSelected ? (
          <span
            key={a.id}
            className={`rounded-md border px-2.5 py-1 font-medium ${cls}`}
          >
            {label}
          </span>
        ) : (
          <Link
            key={a.id}
            href={`/dashboard/websites/${websiteId}/seo?audit=${a.id}`}
            className={`rounded-md border px-2.5 py-1 ${cls}`}
          >
            {label}
          </Link>
        );
      })}
    </div>
  );
}
