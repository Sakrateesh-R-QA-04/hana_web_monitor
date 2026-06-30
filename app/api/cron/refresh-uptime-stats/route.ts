import { NextResponse } from "next/server";
import { sql } from "kysely";
import { db } from "@/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * Refreshes `dbo.hwm_website_uptime_stats_cache` by invoking the
 * `dbo.hwm_refresh_website_uptime_stats` stored procedure. The dashboard's
 * OverviewPage reads from that cache; without a regular refresh the
 * numbers go stale.
 *
 * Cadence: typically every 1–2 minutes, driven by either the in-process
 * cron daemon (lib/cronDaemon.ts :: statsTick) or an external scheduler.
 *
 * Auth: same shared secret as the monitor endpoint.
 */
async function handle(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json(
      { error: "CRON_SECRET not configured" },
      { status: 500 }
    );
  }
  const header =
    req.headers.get("x-cron-secret") ||
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (header !== secret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const started = Date.now();
  try {
    await sql`EXEC dbo.hwm_refresh_website_uptime_stats`.execute(db);
    const ms = Date.now() - started;
    return NextResponse.json({ ok: true, refreshed_in_ms: ms });
  } catch (e) {
    const message = (e as Error).message ?? "unknown";
    console.error("[cron:stats] refresh failed", e);
    return NextResponse.json(
      { ok: false, error: message, elapsed_ms: Date.now() - started },
      { status: 500 }
    );
  }
}

export const GET = handle;
export const POST = handle;
