/**
 * Apply a pending site redirect now (force-apply, bypassing the
 * two-observation auto-confirm). Triggered by the [Apply now] button
 * on the website detail page's <SiteRedirects> card.
 *
 * Flow:
 *   1. Auth.
 *   2. forceApplySiteRedirect() — swaps base_url, clears sitemap
 *      discovery state, stamps the redirect row applied_by=user.email.
 *   3. syncSitemap() — kicks an immediate sitemap re-sync against the
 *      new domain so the user sees fresh routes on page refresh.
 *
 * Returns the new base_url + the sitemap sync result so the UI can
 * show "applied + N routes discovered".
 */
import { NextResponse } from "next/server";
import { requireApiAuth, getCurrentUser } from "@/lib/auth";
import { forceApplySiteRedirect } from "@/services/siteRedirect";
import { syncSitemap } from "@/services/routes";

type Ctx = { params: Promise<{ id: string; redirectId: string }> };

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(_req: Request, props: Ctx) {
  const unauth = await requireApiAuth();
  if (unauth) return unauth;
  const user = await getCurrentUser();
  const appliedBy = user?.email ?? "manual-apply";

  const { id: websiteId, redirectId } = await props.params;
  const idNum = Number(redirectId);
  if (!Number.isFinite(idNum)) {
    return NextResponse.json({ error: "Invalid redirectId" }, { status: 400 });
  }

  try {
    const applied = await forceApplySiteRedirect(idNum, appliedBy);
    if (applied.websiteId !== websiteId) {
      return NextResponse.json(
        { error: "redirect belongs to a different website" },
        { status: 400 }
      );
    }
    // Best-effort follow-up sitemap sync against the new domain. If it
    // fails, the apply itself still stuck — surface the sync error
    // separately so the UI can show a warning rather than rolling back.
    let sync: Awaited<ReturnType<typeof syncSitemap>> | null = null;
    let syncError: string | null = null;
    try {
      sync = await syncSitemap(websiteId);
    } catch (e) {
      syncError = e instanceof Error ? e.message : String(e);
    }
    return NextResponse.json({
      ok: true,
      newBaseUrl: applied.newBaseUrl,
      appliedBy,
      sync,
      syncError,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const status =
      msg === "redirect not found"
        ? 404
        : msg.startsWith("redirect is already")
        ? 409
        : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}
