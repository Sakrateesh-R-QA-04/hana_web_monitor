import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import type { Website, Route } from "@/types/database";

export interface IncidentRow {
  route: Route;
  website: Website | undefined;
  sinceIso: string | null;
}

/**
 * Slim alert strip surfaced on the overview page when one or more routes are
 * currently DOWN. Kept deliberately compact — a left accent bar plus a single
 * line per incident. Hidden entirely when everything is healthy.
 */
export function ActiveIncidents({ incidents }: { incidents: IncidentRow[] }) {
  if (incidents.length === 0) return null;

  const MAX_INLINE = 4;
  const shown = incidents.slice(0, MAX_INLINE);
  const remaining = incidents.length - shown.length;

  return (
    <div className="card border-l-4 border-l-down p-3">
      <div className="flex items-center gap-2 text-sm">
        <AlertTriangle size={14} className="text-down shrink-0" />
        <span className="font-medium">
          {incidents.length} active incident{incidents.length === 1 ? "" : "s"}
        </span>
        <span className="text-[color:var(--muted)]">·</span>
        <span className="text-[color:var(--muted)]">sorted by duration</span>
      </div>

      <ul className="mt-2 text-sm divide-y">
        {shown.map(({ route, website, sinceIso }) => (
          <li
            key={route.id}
            className="py-1.5 grid grid-cols-[1fr_auto] items-center gap-3"
          >
            <div className="min-w-0 truncate">
              {website ? (
                <Link
                  href={`/dashboard/websites/${website.id}`}
                  className="hover:underline"
                >
                  {website.name}
                </Link>
              ) : (
                <span>Unknown</span>
              )}
              <span className="ml-2 font-mono text-xs text-[color:var(--muted)]">
                {route.path}
              </span>
            </div>
            <div className="text-xs text-down font-medium whitespace-nowrap">
              {sinceIso
                ? `down ${formatDistanceToNow(new Date(sinceIso))}`
                : "down"}
            </div>
          </li>
        ))}
      </ul>

      {remaining > 0 && (
        <div className="mt-2 text-xs">
          <Link
            href="/dashboard/alerts?type=DOWN"
            className="text-brand-600 hover:underline"
          >
            + {remaining} more →
          </Link>
        </div>
      )}
    </div>
  );
}
