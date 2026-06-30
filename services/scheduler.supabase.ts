/**
 * Supabase impl of the scheduler data-access helpers.
 *
 * The Supabase backend doesn't actually have a `scheduled_jobs` table
 * (the feature lives in MSSQL). When the app runs against Supabase we
 * degrade to "scheduling not available" — read methods return null /
 * empty list, write methods throw.
 *
 * We keep the file so the barrel pattern (USE_MSSQL flag picks the
 * impl) keeps working without conditional imports at every call site.
 */

// Re-export the pure-client constants module so callers can keep
// importing from @/services/scheduler when on the server.
export {
  SCHEDULED_INTERVALS,
  INTERVALS_FOR_JOB,
} from "@/lib/scheduler-constants";
export type {
  ScheduledInterval,
  ScheduledJobName,
} from "@/lib/scheduler-constants";

import type {
  ScheduledInterval,
  ScheduledJobName,
} from "@/lib/scheduler-constants";

export interface ScheduledJobRow {
  job_name: ScheduledJobName;
  enabled: boolean;
  interval_minutes: ScheduledInterval;
  last_run_at: string | null;
  next_run_at: string | null;
  last_status: "ok" | "partial" | "failed" | null;
  last_summary: string | null;
  updated_at: string;
}

const NOT_AVAILABLE_MSG =
  "Scheduler is only available when USE_MSSQL=1 — the Supabase backend has no scheduled_jobs table.";

export async function listScheduledJobs(): Promise<ScheduledJobRow[]> {
  return [];
}

export async function getScheduledJob(
  _jobName: ScheduledJobName
): Promise<ScheduledJobRow | null> {
  return null;
}

export async function upsertScheduledJob(_input: {
  jobName: ScheduledJobName;
  enabled: boolean;
  intervalMinutes: ScheduledInterval;
}): Promise<ScheduledJobRow> {
  throw new Error(NOT_AVAILABLE_MSG);
}

export async function listDueJobs(): Promise<ScheduledJobRow[]> {
  return [];
}

export async function markJobRun(_input: {
  jobName: ScheduledJobName;
  status: "ok" | "partial" | "failed";
  summary: string | null;
}): Promise<void> {
  // Silently no-op.
}
