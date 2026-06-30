import { NextResponse } from "next/server";
import { runSeoAudit } from "@/services/seo";
import { getWebsite } from "@/services/websites";
import { listRoutes } from "@/services/routes";
import { requireApiAuth } from "@/lib/auth";
import type { SeoEnvironment } from "@/types/database";

type Ctx = { params: Promise<{ id: string }> };

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

// Prevent overlapping audits for the same website+environment on this
// server instance. Using a composite key lets a staging audit run while a
// live audit is already in flight (they hit different URLs anyway).
const inFlight = new Map<string, Promise<unknown>>();
const flightKey = (id: string, env: SeoEnvironment) => `${id}::${env}`;

/**
 * Kick off an SEO audit for one website. Fire-and-forget:
 *   - Ownership is verified against the user session.
 *   - Work runs against the service-role client (so it can write rows).
 *   - Responds immediately with `{ queued: true, audit_id? }`; the audit
 *     updates `seo_audits.status` on completion so the UI can poll.
 *
 * Body (JSON, optional): { "environment": "live" | "staging" }
 *   Defaults to "live". Requesting "staging" on a website whose
 *   `staging_url` is null returns 400.
 */
export async function POST(req: Request, props: Ctx) {
  const params = await props.params;
  try {
    // Backend-aware auth (Supabase or NextAuth via AUTH_BACKEND).
    const unauth = await requireApiAuth();
    if (unauth) return unauth;

    // Parse & validate `environment` from body (JSON optional).
    let environment: SeoEnvironment = "live";
    try {
      const raw = await req.text();
      if (raw.trim()) {
        const body = JSON.parse(raw);
        if (body?.environment === "staging" || body?.environment === "live") {
          environment = body.environment;
        }
      }
    } catch {
      // Malformed JSON — fall back to default.
    }

    // Backend-aware via services/* (USE_MSSQL flag).
    const website = await getWebsite(params.id);
    if (!website)
      return NextResponse.json({ error: "Not found" }, { status: 404 });

    if (environment === "staging" && !website.staging_url) {
      return NextResponse.json(
        {
          error:
            "Staging URL not configured for this website. Add one in the website settings first.",
        },
        { status: 400 }
      );
    }

    const key = flightKey(website.id, environment);
    if (inFlight.has(key)) {
      return NextResponse.json({
        ok: true,
        queued: false,
        reason: `${environment} audit already running`,
      });
    }

    // listRoutes already filters to active=true via the service.
    const routes = (await listRoutes(website.id)).filter((r) => r.is_active);

    // runSeoAudit reads/writes through services/seoData (USE_MSSQL aware).
    const promise = runSeoAudit(website, routes, { environment })
      .catch((e) => {
        console.error("[seo] audit crashed", e);
      })
      .finally(() => {
        inFlight.delete(key);
      });
    inFlight.set(key, promise);

    return NextResponse.json({ ok: true, queued: true, environment });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? "Error" }, { status: 500 });
  }
}
