"use client";

import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { format } from "date-fns";
import type { MonitoringLog } from "@/types/database";

/**
 * Response-time trend chart for a website. Each point is a single
 * monitoring_log; gaps appear naturally where checks failed (DOWN logs
 * have null response_ms). UptimeRobot-style gradient area beneath the
 * line, no animation, theme-aware grid lines.
 */
export function ResponseTimeChart({
  logs,
  height = 220,
}: {
  logs: MonitoringLog[];
  height?: number;
}) {
  // Reverse so earliest is leftmost.
  const data = [...logs]
    .reverse()
    .map((l) => ({
      t: new Date(l.checked_at).getTime(),
      // Render as null (gap) when the check failed — don't fake a 0ms
      // dip into the chart.
      ms: l.status === "UP" ? l.response_ms ?? null : null,
    }));

  if (data.length === 0 || data.every((d) => d.ms == null)) {
    return (
      <div
        className="grid place-items-center text-sm text-[color:var(--muted)]"
        style={{ height }}
      >
        No response-time data yet.
      </div>
    );
  }

  return (
    <div style={{ width: "100%", height }}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart
          data={data}
          margin={{ top: 8, right: 16, left: 0, bottom: 4 }}
        >
          <defs>
            <linearGradient id="rt-grad" x1="0" y1="0" x2="0" y2="1">
              <stop
                offset="0%"
                stopColor="rgb(30 64 175)"
                stopOpacity={0.35}
              />
              <stop
                offset="100%"
                stopColor="rgb(30 64 175)"
                stopOpacity={0}
              />
            </linearGradient>
          </defs>
          <CartesianGrid
            strokeDasharray="3 3"
            stroke="currentColor"
            opacity={0.15}
          />
          <XAxis
            dataKey="t"
            type="number"
            domain={["dataMin", "dataMax"]}
            tickFormatter={(v) => format(new Date(v), "HH:mm")}
            stroke="currentColor"
            opacity={0.6}
            tick={{ fontSize: 11 }}
            minTickGap={32}
          />
          <YAxis
            stroke="currentColor"
            opacity={0.6}
            tick={{ fontSize: 11 }}
            tickFormatter={(v) => `${v}ms`}
            width={56}
          />
          <Tooltip
            contentStyle={{
              fontSize: 12,
              backgroundColor: "var(--card)",
              border: "1px solid var(--border)",
              borderRadius: 6,
            }}
            labelFormatter={(v) =>
              format(new Date(v as number), "MMM d, HH:mm:ss")
            }
            formatter={(v: any) => [
              v == null ? "—" : `${v} ms`,
              "Response",
            ]}
          />
          <Area
            type="monotone"
            dataKey="ms"
            stroke="rgb(30 64 175)"
            strokeWidth={2}
            fill="url(#rt-grad)"
            connectNulls={false}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
