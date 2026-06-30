/**
 * POST /api/websites/[id]/recheck
 *
 * "Restart the stale website" — forces the monitor to re-check every
 * active route on this site at the very next sweep tick, ahead of all
 * other due routes.
 *
 * How it works: the monitor sweep sorts due routes by last_checked_at
 * ascending (NULLs first — see services/monitor.ts). Setting
 * last_checked_at = NULL on this site's routes pushes them all to the
 * top of the queue, so the next 60-second tick processes them before
 * touching anything else.
 *
 * No need to wait for the configured interval. No need to restart the
 * daemon. The change takes effect within ~60 seconds.
 *
 * Authentication: standard auth required. Anyone signed into the app
 * can trigger a re-check (this is a shared internal tool, see
 * migration 009 for the access model).
 */
import { NextResponse } from "next/server";
import { getWebsite } from "@/services/websites";
import { requeueRoutesForRecheck } from "@/services/routes";
import { requireApiAuth } from "@/lib/auth";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_req: Request, props: Ctx) {
  // Backend-aware auth (Supabase or NextAuth).
  const unauth = await requireApiAuth();
  if (unauth) return unauth;

  const params = await props.params;

  // Backend-aware via services/* — Supabase or MSSQL based on USE_MSSQL.
  const website = await getWebsite(params.id);
  if (!website) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  let queued = 0;
  try {
    queued = await requeueRoutesForRecheck(params.id);
  } catch (e) {
    return NextResponse.json(
      { error: (e as { message?: string })?.message ?? "Re-check failed" },
      { status: 500 }
    );
  }

  return NextResponse.json({
    ok: true,
    websiteId: website.id,
    websiteName: website.name,
    routesQueued: queued,
    isPaused: !website.is_active,
    message: website.is_active
      ? `Queued ${queued} routes for immediate re-check on the next sweep (within 60s).`
      : `Site is paused — un-pause it before routes will actually be checked.`,
  });
}
