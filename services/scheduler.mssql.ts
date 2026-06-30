/**
 * MSSQL impl of the scheduler data-access helpers — backs the
 * /dashboard/scheduler page and the cron tick that fires recurring
 * jobs ('seo', 'sitemap').
 *
 * Storage is the `dbo.hwm_scheduled_jobs` singleton table. See
 * db/migrations/004_scheduled_jobs.sql + 005_scheduler_minutes_and_sitemap.sql
 * for the DDL evolution.
 */
import { sql } from "kysely";
import { db } from "@/db";
import { pgError } from "@/lib/utils";

// Re-export the type aliases + per-job interval menus so the barrel
// can pull them from one place.
export type {
  ScheduledJobName,
  ScheduledInterval,
  ScheduledJobRow,
} from "./scheduler.supabase";
export {
  SCHEDULED_INTERVALS,
  INTERVALS_FOR_JOB,
} from "./scheduler.supabase";

import type {
  ScheduledJobName,
  ScheduledInterval,
  ScheduledJobRow,
} from "./scheduler.supabase";
import { SCHEDULED_INTERVALS } from "./scheduler.supabase";

/** All configured jobs, ordered by name. */
export async function listScheduledJobs(): Promise<ScheduledJobRow[]> {
  try {
    const rows = await db
      .selectFrom("hwm_scheduled_jobs")
      .selectAll()
      .orderBy("job_name", "asc")
      .execute();
    return rows as ScheduledJobRow[];
  } catch (e) {
    throw pgError(
      e as { code?: string; message?: string },
      "listScheduledJobs"
    );
  }
}

export async function getScheduledJob(
  jobName: ScheduledJobName
): Promise<ScheduledJobRow | null> {
  try {
    const row = await db
      .selectFrom("hwm_scheduled_jobs")
      .selectAll()
      .where("job_name", "=", jobName)
      .executeTakeFirst();
    return (row ?? null) as ScheduledJobRow | null;
  } catch (e) {
    throw pgError(
      e as { code?: string; message?: string },
      "getScheduledJob"
    );
  }
}

/**
 * Save the enabled flag + interval. Recomputes next_run_at:
 *   * disabled  → next_run_at = NULL (won't fire)
 *   * enabling  → next_run_at = NOW (fires on the next daemon tick)
 *   * already-enabled, interval changed → next_run_at = last_run_at + interval
 *     (or NOW if never run)
 */
export async function upsertScheduledJob(input: {
  jobName: ScheduledJobName;
  enabled: boolean;
  intervalMinutes: ScheduledInterval;
}): Promise<ScheduledJobRow> {
  if (!SCHEDULED_INTERVALS.includes(input.intervalMinutes)) {
    throw new Error(
      `Invalid interval_minutes=${input.intervalMinutes}; expected one of ${SCHEDULED_INTERVALS.join(", ")}`
    );
  }

  const existing = await getScheduledJob(input.jobName);
  const now = new Date();
  const intervalMs = input.intervalMinutes * 60_000;

  let nextRunAt: Date | null;
  if (!input.enabled) {
    nextRunAt = null;
  } else if (!existing || !existing.enabled) {
    // Newly enabled: fire on the next daemon tick.
    nextRunAt = now;
  } else if (existing.interval_minutes !== input.intervalMinutes) {
    // Interval changed mid-flight: recompute from last run, or fire
    // now if there's never been a run.
    if (existing.last_run_at) {
      const last = new Date(existing.last_run_at).getTime();
      nextRunAt = new Date(last + intervalMs);
    } else {
      nextRunAt = now;
    }
  } else {
    // Same interval, still enabled — leave next_run_at alone.
    nextRunAt = existing.next_run_at ? new Date(existing.next_run_at) : now;
  }

  try {
    if (existing) {
      await db
        .updateTable("hwm_scheduled_jobs")
        .set({
          enabled: input.enabled,
          interval_minutes: input.intervalMinutes,
          next_run_at: nextRunAt,
          updated_at: sql`SYSUTCDATETIME()` as never,
        })
        .where("job_name", "=", input.jobName)
        .execute();
    } else {
      await db
        .insertInto("hwm_scheduled_jobs")
        .values({
          job_name: input.jobName,
          enabled: input.enabled,
          interval_minutes: input.intervalMinutes,
          next_run_at: nextRunAt,
        })
        .execute();
    }

    const reloaded = await getScheduledJob(input.jobName);
    if (!reloaded) {
      throw new Error(
        `scheduled_jobs row '${input.jobName}' missing after upsert`
      );
    }
    return reloaded;
  } catch (e) {
    throw pgError(
      e as { code?: string; message?: string },
      "upsertScheduledJob"
    );
  }
}

/**
 * Jobs whose next_run_at <= now (and enabled). The cron tick reads
 * this every few minutes and dispatches the matching workload.
 */
export async function listDueJobs(): Promise<ScheduledJobRow[]> {
  try {
    const rows = await db
      .selectFrom("hwm_scheduled_jobs")
      .selectAll()
      .where("enabled", "=", true)
      .where("next_run_at", "is not", null)
      .where("next_run_at", "<=", sql`SYSUTCDATETIME()` as never)
      .execute();
    return rows as ScheduledJobRow[];
  } catch (e) {
    throw pgError(e as { code?: string; message?: string }, "listDueJobs");
  }
}

/**
 * Stamp last_run_at, recompute next_run_at, persist outcome summary.
 * Called by the cron tick after the workload finishes (success or fail).
 */
export async function markJobRun(input: {
  jobName: ScheduledJobName;
  status: "ok" | "partial" | "failed";
  summary: string | null;
}): Promise<void> {
  try {
    const existing = await getScheduledJob(input.jobName);
    if (!existing) return;
    const lastRun = new Date();
    const nextRun = new Date(
      lastRun.getTime() + existing.interval_minutes * 60_000
    );

    await db
      .updateTable("hwm_scheduled_jobs")
      .set({
        last_run_at: lastRun,
        next_run_at: existing.enabled ? nextRun : null,
        last_status: input.status,
        last_summary: input.summary?.slice(0, 400) ?? null,
        updated_at: sql`SYSUTCDATETIME()` as never,
      })
      .where("job_name", "=", input.jobName)
      .execute();
  } catch (e) {
    console.error("[scheduler] markJobRun failed", e);
  }
}
