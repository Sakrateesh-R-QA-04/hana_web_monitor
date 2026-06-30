import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Nightly log-retention job. Deletes monitoring_logs older than
 * LOG_RETENTION_DAYS (default 30) and alerts older than
 * ALERT_RETENTION_DAYS (default 90).
 *
 * Auth: same shared secret as the monitor endpoint.
 */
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

  const logDays = Math.max(1, Number(process.env.LOG_RETENTION_DAYS) || 30);
  const alertDays = Math.max(1, Number(process.env.ALERT_RETENTION_DAYS) || 90);

  const logCutoff = new Date(Date.now() - logDays * 86_400_000).toISOString();
  const alertCutoff = new Date(Date.now() - alertDays * 86_400_000).toISOString();

  const sb = createServiceClient();

  const logsDel = await sb
    .from("monitoring_logs")
    .delete({ count: "exact" })
    .lt("checked_at", logCutoff);

  const alertsDel = await sb
    .from("alerts")
    .delete({ count: "exact" })
    .lt("created_at", alertCutoff);

  return NextResponse.json({
    ok: true,
    logs: {
      retention_days: logDays,
      cutoff: logCutoff,
      deleted: logsDel.count ?? 0,
      error: logsDel.error?.message ?? null,
    },
    alerts: {
      retention_days: alertDays,
      cutoff: alertCutoff,
      deleted: alertsDel.count ?? 0,
      error: alertsDel.error?.message ?? null,
    },
  });
}

export const GET = handle;
export const POST = handle;
