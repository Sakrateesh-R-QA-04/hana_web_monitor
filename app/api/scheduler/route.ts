/**
 * GET /api/scheduler
 *   List all scheduled jobs (currently just 'seo'). Returns a stable
 *   shape even when the backend doesn't support scheduling — clients
 *   should branch on `available`.
 */
import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/auth";
import {
  listScheduledJobs,
  SCHEDULER_AVAILABLE,
} from "@/services/scheduler";

export const dynamic = "force-dynamic";

export async function GET() {
  const unauth = await requireApiAuth();
  if (unauth) return unauth;

  if (!SCHEDULER_AVAILABLE) {
    return NextResponse.json({
      available: false,
      reason:
        "Scheduler requires USE_MSSQL=1 — the Supabase backend has no scheduled_jobs table.",
      jobs: [],
    });
  }

  const jobs = await listScheduledJobs();
  return NextResponse.json({ available: true, jobs });
}
