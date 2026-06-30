/**
 * GET /api/websites/[id]/compat/[buildId]/pdf
 *   Generate and stream a PDF compatibility report for the specified build.
 *
 *   Auth: requires a logged-in user. The build must belong to the website
 *   the URL path references (cross-site IDs are rejected with 404).
 */
import { NextResponse } from "next/server";
import { renderCompatPdf } from "@/services/compatPdf";
import { requireApiAuth } from "@/lib/auth";
import { getWebsite } from "@/services/websites";
import { getBuildById } from "@/services/compatData";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string; buildId: string }> };

export async function GET(_req: Request, props: Ctx) {
  const unauth = await requireApiAuth();
  if (unauth) return unauth;
  const params = await props.params;

  // Backend-aware data access (services/websites + services/compatData)
  // and storage (lib/storage). Storage downloads are credentials-free
  // for the filesystem backend; Supabase still uses the service-role
  // key configured inside lib/storage/supabase.ts.
  const website = await getWebsite(params.id);
  if (!website) {
    return NextResponse.json({ error: "Website not found" }, { status: 404 });
  }

  const build = await getBuildById(params.id, params.buildId);
  if (!build) {
    return NextResponse.json({ error: "Build not found" }, { status: 404 });
  }

  try {
    const pdf = await renderCompatPdf({
      website,
      build,
    });

    const safeName = website.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
    const stamp = new Date(build.started_at).toISOString().slice(0, 10);
    const filename = `compat-${safeName}-${stamp}.pdf`;

    return new Response(pdf as BodyInit, {
      status: 200,
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `attachment; filename="${filename}"`,
        "cache-control": "no-store",
      },
    });
  } catch (e: any) {
    return NextResponse.json(
      { error: e?.message ?? "Failed to render PDF" },
      { status: 500 }
    );
  }
}
