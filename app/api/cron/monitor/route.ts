import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { runMonitoringSweep } from "@/services/monitor";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300; // Vercel: up to 5 min for Pro plan.

/**
 * Invoked by an external scheduler (Vercel Cron, GitHub Actions, local
 * node-cron, cron-job.org). Authorization: header `x-cron-secret` must match
 * `CRON_SECRET`.
 *
 * This endpoint is **fire-and-forget**: it kicks off the sweep and returns
 * immediately, so the scheduler's HTTP client never waits on a long-running
 * response. The sweep itself keeps running in the Node process (locally) or
 * the Vercel function instance (up to `maxDuration`).
 *
 * An in-flight guard prevents the next scheduled tick from stacking another
 * sweep on top of a running one — if the previous sweep hasn't finished, we
 * skip this tick. The "is route due?" filter inside `runMonitoringSweep`
 * handles de-dup across overlapping instances on serverless, too.
 */

// Module-scoped because the Next.js server process is long-lived in dev and
// Vercel instances reuse hot starts. Skipping a few ticks during a slow sweep
// is fine; the next one catches up.
let sweepInFlight: Promise<unknown> | null = null;

async function handle(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 500 });
  }

  const header =
    req.headers.get("x-cron-secret") ||
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");

  if (header !== secret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (sweepInFlight) {
    return NextResponse.json({ ok: true, skipped: "previous sweep still running" });
  }

  const sb = createServiceClient();
  const started = Date.now();

  sweepInFlight = runMonitoringSweep(sb)
    .then((result) => {
      console.log(
        `[cron] sweep finished in ${Date.now() - started}ms, checked ${result.checked}`
      );
      return result;
    })
    .catch((e) => {
      console.error("[cron] sweep crashed", e);
    })
    .finally(() => {
      sweepInFlight = null;
    });

  return NextResponse.json({ ok: true, queued: true });
}

export const GET = handle;
export const POST = handle;
