"use client";

import { format } from "date-fns";
import type { HourBucket } from "@/lib/uptime";

/**
 * 24 vertical bars showing UP / DOWN / no-data status per hour, mirroring
 * UptimeRobot's Last 24 hours visualization. Each bar is a tooltip with
 * the exact hour and stats.
 *
 * Colors map to our existing theme tokens:
 *   - UP   → text-up    (brand green)
 *   - DOWN → text-down  (brand red)
 *   - NONE → muted gray
 */
export function UptimeBars({
  buckets,
  height = 28,
}: {
  buckets: HourBucket[];
  height?: number;
}) {
  return (
    <div className="flex items-end gap-[3px]" style={{ height }}>
      {buckets.map((b, i) => {
        const cls =
          b.status === "UP"
            ? "bg-up"
            : b.status === "DOWN"
              ? "bg-down"
              : "bg-[color:var(--border)]";
        const tooltip =
          b.status === "NONE"
            ? `${format(new Date(b.startIso), "MMM d, HH:00")} — no checks recorded`
            : `${format(new Date(b.startIso), "MMM d, HH:00")} — ${b.upCount} up, ${b.downCount} down${
                b.avgResponseMs != null ? ` · avg ${b.avgResponseMs} ms` : ""
              }`;
        return (
          <span
            key={i}
            title={tooltip}
            className={`flex-1 rounded-sm ${cls}`}
            style={{ height: "100%" }}
            aria-label={tooltip}
          />
        );
      })}
    </div>
  );
}
