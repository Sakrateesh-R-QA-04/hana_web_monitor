/**
 * Backend-routing barrel for the scheduler data-access helpers.
 * See services/websites.ts for the design rationale.
 *
 * Currently the scheduler feature only ships against MSSQL — under
 * Supabase the impl returns empty/no-op so the dashboard can render
 * an "unavailable" notice instead of crashing.
 */
import { USE_MSSQL } from "@/lib/backend";
import * as supabaseImpl from "./scheduler.supabase";
import * as mssqlImpl from "./scheduler.mssql";

const impl = USE_MSSQL ? mssqlImpl : supabaseImpl;

export const listScheduledJobs = impl.listScheduledJobs;
export const getScheduledJob = impl.getScheduledJob;
export const upsertScheduledJob = impl.upsertScheduledJob;
export const listDueJobs = impl.listDueJobs;
export const markJobRun = impl.markJobRun;

export {
  SCHEDULED_INTERVALS,
  INTERVALS_FOR_JOB,
} from "./scheduler.supabase";

export type {
  ScheduledJobName,
  ScheduledInterval,
  ScheduledJobRow,
} from "./scheduler.supabase";

/** Whether the configured backend actually supports the scheduler. */
export const SCHEDULER_AVAILABLE = USE_MSSQL;
