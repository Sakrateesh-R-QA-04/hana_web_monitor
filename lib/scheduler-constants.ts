/**
 * Pure-client constants + type aliases for the scheduler feature.
 *
 * Separated from `services/scheduler.ts` because the service barrel
 * dynamically imports the MSSQL driver — bundling that into the
 * client would drag in Node-only modules (`tls`, `net`, `dgram`),
 * which Turbopack rejects.
 *
 * Server code can still import these directly from
 * `@/services/scheduler` (which re-exports them).
 */

// Every interval the database CHECK constraint accepts.
export const SCHEDULED_INTERVALS = [
  5,
  10,
  15,
  30,
  45,
  60,
  180,
  360,
  720,
  1440,
  4320,
  7200,
  10080,
  20160,
  43200,
] as const;
export type ScheduledInterval = (typeof SCHEDULED_INTERVALS)[number];

export type ScheduledJobName = "seo" | "sitemap";

/**
 * Per-job interval menus. SEO audits are minutes-heavy per site so
 * sub-hour intervals would be silly; sitemap syncs are cheap so we
 * expose granular minute-level cadences.
 */
export const INTERVALS_FOR_JOB: Record<
  ScheduledJobName,
  readonly ScheduledInterval[]
> = {
  seo: [1440, 4320, 7200, 10080, 20160, 43200],
  sitemap: [5, 10, 15, 30, 45, 60, 180, 360, 720, 1440],
};
