/**
 * PATCH /api/scheduler/[jobName]
 *   Body: { enabled: boolean, intervalMinutes: number }
 *
 *   Updates the schedule. Recomputes `next_run_at` based on the new
 *   state — see services/scheduler.mssql.ts::upsertScheduledJob.
 *
 * Valid jobNames: 'seo' | 'sitemap'
 * Valid intervalMinutes: one of SCHEDULED_INTERVALS
 *   (5, 10, 15, 30, 45, 60, 180, 360, 720, 1440, 4320, 7200,
 *    10080, 20160, 43200) and within INTERVALS_FOR_JOB[jobName].
 */
import { NextResponse, type NextRequest } from "next/server";
import { requireApiAuth } from "@/lib/auth";
import {
  upsertScheduledJob,
  SCHEDULED_INTERVALS,
  INTERVALS_FOR_JOB,
  SCHEDULER_AVAILABLE,
  type ScheduledInterval,
  type ScheduledJobName,
} from "@/services/scheduler";

export const dynamic = "force-dynamic";

const VALID_JOB_NAMES = new Set<ScheduledJobName>(["seo", "sitemap"]);

type Ctx = { params: Promise<{ jobName: string }> };

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const unauth = await requireApiAuth();
  if (unauth) return unauth;

  if (!SCHEDULER_AVAILABLE) {
    return NextResponse.json(
      { error: "Scheduler not available — set USE_MSSQL=1." },
      { status: 503 }
    );
  }

  const { jobName: raw } = await ctx.params;
  if (!VALID_JOB_NAMES.has(raw as ScheduledJobName)) {
    return NextResponse.json(
      {
        error: `Unknown job name '${raw}'. Valid: ${Array.from(VALID_JOB_NAMES).join(", ")}`,
      },
      { status: 404 }
    );
  }
  const jobName = raw as ScheduledJobName;

  let body: { enabled?: unknown; intervalMinutes?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  if (typeof body.enabled !== "boolean") {
    return NextResponse.json(
      { error: "`enabled` must be a boolean" },
      { status: 400 }
    );
  }
  const intervalMinutes = Number(body.intervalMinutes);
  if (
    !SCHEDULED_INTERVALS.includes(intervalMinutes as ScheduledInterval)
  ) {
    return NextResponse.json(
      {
        error: `\`intervalMinutes\` must be one of ${SCHEDULED_INTERVALS.join(", ")}`,
      },
      { status: 400 }
    );
  }

  // Each job has its own allowed sub-set of intervals (sitemap accepts
  // sub-hour values; SEO doesn't). Reject mismatched picks defensively
  // — the UI already gates this but the API is the source of truth.
  const allowedForJob = INTERVALS_FOR_JOB[jobName];
  if (!allowedForJob.includes(intervalMinutes as ScheduledInterval)) {
    return NextResponse.json(
      {
        error: `\`intervalMinutes=${intervalMinutes}\` is not allowed for job '${jobName}'. Allowed: ${allowedForJob.join(", ")}`,
      },
      { status: 400 }
    );
  }

  try {
    const job = await upsertScheduledJob({
      jobName,
      enabled: body.enabled,
      intervalMinutes: intervalMinutes as ScheduledInterval,
    });
    return NextResponse.json({ job });
  } catch (e) {
    return NextResponse.json(
      { error: (e as Error).message ?? "Failed to update schedule" },
      { status: 500 }
    );
  }
}
