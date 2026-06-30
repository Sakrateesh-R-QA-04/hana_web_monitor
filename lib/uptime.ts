/**
 * Pure helpers for rolling up monitoring_logs into the views the website
 * detail page needs (UptimeRobot-style hourly bars, currently-up duration,
 * response time series). All functions are synchronous and side-effect
 * free so they can run in a server component or be unit-tested cheaply.
 */
import type { CheckStatus, MonitoringLog } from "@/types/database";

// ─── Currently-up duration ──────────────────────────────────────────────

/**
 * Find the moment a route most recently transitioned into its current
 * status. For an UP route, that's the timestamp of the last DOWN log
 * (i.e. when it came back up). If no DOWN exists in the window, return
 * the oldest log we have — meaning "up since at least then".
 *
 * Returns null if the route has no logs at all.
 */
export function findCurrentRunStartedAt(
  logs: MonitoringLog[],
  currentStatus: CheckStatus | null
): string | null {
  if (logs.length === 0 || !currentStatus) return null;

  // Logs are typically newest-first from the DB; sort ascending to scan
  // chronologically.
  const asc = [...logs].sort((a, b) =>
    a.checked_at.localeCompare(b.checked_at)
  );

  // Walk from newest backwards to find the first log whose status differs
  // from the current one — the run started just AFTER that log.
  for (let i = asc.length - 1; i >= 0; i--) {
    if (asc[i].status !== currentStatus) {
      const next = asc[i + 1];
      return next ? next.checked_at : asc[i].checked_at;
    }
  }
  // All logs have the same status — run started at the oldest known log.
  return asc[0].checked_at;
}

/**
 * Format a duration as UptimeRobot does: "5d, 14h, 5m".
 */
export function formatRunDuration(fromIso: string | null, nowMs: number): string {
  if (!fromIso) return "—";
  const fromMs = new Date(fromIso).getTime();
  const ms = Math.max(0, nowMs - fromMs);
  const sec = Math.floor(ms / 1000);
  const days = Math.floor(sec / 86_400);
  const hours = Math.floor((sec % 86_400) / 3_600);
  const mins = Math.floor((sec % 3_600) / 60);
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0 || days > 0) parts.push(`${hours}h`);
  parts.push(`${mins}m`);
  return parts.join(", ");
}

// ─── Hourly status bars (last 24h) ──────────────────────────────────────

export type HourBucket = {
  /** ISO start of the hour. */
  startIso: string;
  /** Status during this hour: "UP" if all checks succeeded, "DOWN" if any
   *  failed, "NONE" if no checks were recorded. */
  status: "UP" | "DOWN" | "NONE";
  upCount: number;
  downCount: number;
  /** Average response time in ms, or null if no UP checks. */
  avgResponseMs: number | null;
};

/**
 * Convert pre-aggregated hourly rows from the
 * `hourly_uptime_for_website` RPC into the 24-bucket array UptimeBars
 * needs to render. Hours with no rows (RPC didn't return them) become
 * "NONE" (no checks recorded). Order is oldest → newest.
 *
 * Use this in preference to bucketIntoHours when you don't have all the
 * raw logs locally — for sites with hundreds of routes that's the
 * common case.
 */
export type HourlyAggregate = {
  hour_start: string;
  up_count: number | string;
  down_count: number | string;
  avg_response_ms: number | string | null;
};

export function bucketsFromAggregates(
  aggregates: HourlyAggregate[],
  endMs: number = Date.now()
): HourBucket[] {
  const endTopOfHour = new Date(endMs);
  endTopOfHour.setMinutes(0, 0, 0);
  const endTopMs = endTopOfHour.getTime() + 60 * 60_000;

  const buckets: HourBucket[] = [];
  for (let i = 23; i >= 0; i--) {
    const start = new Date(endTopMs - (i + 1) * 60 * 60_000);
    buckets.push({
      startIso: start.toISOString(),
      status: "NONE",
      upCount: 0,
      downCount: 0,
      avgResponseMs: null,
    });
  }

  const byStart: Record<string, HourBucket> = {};
  for (const b of buckets) byStart[b.startIso] = b;

  for (const agg of aggregates) {
    const hourStart = new Date(agg.hour_start);
    hourStart.setMinutes(0, 0, 0);
    const key = hourStart.toISOString();
    const bucket = byStart[key];
    if (!bucket) continue;
    bucket.upCount = Number(agg.up_count) || 0;
    bucket.downCount = Number(agg.down_count) || 0;
    const avg = Number(agg.avg_response_ms);
    bucket.avgResponseMs = avg > 0 ? avg : null;
  }

  for (const b of buckets) {
    if (b.upCount === 0 && b.downCount === 0) b.status = "NONE";
    else if (b.downCount > 0) b.status = "DOWN";
    else b.status = "UP";
  }

  return buckets;
}

/**
 * Bucket logs into 24 hourly cells ending at `endMs` (default: now). The
 * earliest cell is 23 hours before, the last cell is the current hour.
 *
 * Prefer `bucketsFromAggregates` when feasible — it operates on the
 * server-side aggregate (24 rows max) instead of needing all raw logs
 * for the past day, which scales much better for high-route sites.
 */
export function bucketIntoHours(
  logs: MonitoringLog[],
  endMs: number = Date.now()
): HourBucket[] {
  // Align end to the top of the *current* hour.
  const endTopOfHour = new Date(endMs);
  endTopOfHour.setMinutes(0, 0, 0);
  const endTopMs = endTopOfHour.getTime() + 60 * 60_000;

  const buckets: HourBucket[] = [];
  for (let i = 23; i >= 0; i--) {
    const start = new Date(endTopMs - (i + 1) * 60 * 60_000);
    buckets.push({
      startIso: start.toISOString(),
      status: "NONE",
      upCount: 0,
      downCount: 0,
      avgResponseMs: null,
    });
  }

  // Index buckets by start time for fast lookup.
  const byStart: Record<string, HourBucket> = {};
  for (const b of buckets) byStart[b.startIso] = b;
  const responseSums: Record<string, { sum: number; n: number }> = {};

  for (const log of logs) {
    const t = new Date(log.checked_at).getTime();
    if (t >= endTopMs) continue;
    const hourStart = new Date(t);
    hourStart.setMinutes(0, 0, 0);
    const key = hourStart.toISOString();
    const bucket = byStart[key];
    if (!bucket) continue;
    if (log.status === "UP") {
      bucket.upCount++;
      if (log.response_ms != null) {
        const r = (responseSums[key] ??= { sum: 0, n: 0 });
        r.sum += log.response_ms;
        r.n++;
      }
    } else {
      bucket.downCount++;
    }
  }

  // Resolve final status + avg response per bucket.
  for (const b of buckets) {
    if (b.upCount === 0 && b.downCount === 0) {
      b.status = "NONE";
    } else if (b.downCount > 0) {
      b.status = "DOWN";
    } else {
      b.status = "UP";
    }
    const r = responseSums[b.startIso];
    b.avgResponseMs = r && r.n > 0 ? Math.round(r.sum / r.n) : null;
  }

  return buckets;
}

// ─── Response-time series (for chart) ────────────────────────────────────

export type RtPoint = {
  /** ISO timestamp */
  t: string;
  /** Average response time in ms in this bucket, or null */
  ms: number | null;
};

/**
 * Bucket logs into N evenly-spaced points across the last `windowMinutes`.
 * Default 60 buckets across 24h = 24-min resolution; tweak via `bucketCount`.
 */
export function buildResponseTimeSeries(
  logs: MonitoringLog[],
  windowMinutes: number = 24 * 60,
  bucketCount: number = 60,
  endMs: number = Date.now()
): RtPoint[] {
  const startMs = endMs - windowMinutes * 60_000;
  const bucketMs = (endMs - startMs) / bucketCount;
  const sums = new Array<number>(bucketCount).fill(0);
  const counts = new Array<number>(bucketCount).fill(0);

  for (const log of logs) {
    if (log.status !== "UP" || log.response_ms == null) continue;
    const t = new Date(log.checked_at).getTime();
    if (t < startMs || t >= endMs) continue;
    const idx = Math.min(bucketCount - 1, Math.floor((t - startMs) / bucketMs));
    sums[idx] += log.response_ms;
    counts[idx]++;
  }

  const points: RtPoint[] = [];
  for (let i = 0; i < bucketCount; i++) {
    const t = new Date(startMs + i * bucketMs + bucketMs / 2).toISOString();
    points.push({
      t,
      ms: counts[i] > 0 ? Math.round(sums[i] / counts[i]) : null,
    });
  }
  return points;
}

// ─── Aggregate uptime over arbitrary windows ─────────────────────────────

/**
 * Compute uptime over an arbitrary trailing window. `uptime` is returned
 * as a **percentage 0–100** to match the convention used by Postgres
 * `route_uptime_stats.uptime_24h` and `formatPercent()` — so callers
 * can drop the result straight into `formatPercent(stats.uptime)`
 * without an extra `* 100`.
 */
export function uptimeOverWindow(
  logs: MonitoringLog[],
  windowMs: number,
  endMs: number = Date.now()
): { uptime: number; total: number; ups: number; downs: number } {
  const startMs = endMs - windowMs;
  let ups = 0;
  let downs = 0;
  for (const log of logs) {
    const t = new Date(log.checked_at).getTime();
    if (t < startMs || t > endMs) continue;
    if (log.status === "UP") ups++;
    else downs++;
  }
  const total = ups + downs;
  return {
    uptime: total === 0 ? 0 : (ups / total) * 100,
    total,
    ups,
    downs,
  };
}
