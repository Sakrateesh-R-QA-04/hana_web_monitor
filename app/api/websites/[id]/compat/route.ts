/**
 * POST /api/websites/[id]/compat
 *   Queue a new compatibility build. Body: { browsers: CompatBrowserSpec[],
 *                                             targetUrl?: string }
 *   The worker (services/compatRunner.ts, driven from scripts/cron.ts)
 *   picks it up within ~30 seconds.
 *
 * GET /api/websites/[id]/compat
 *   List recent builds for this website, newest first.
 */
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getWebsite } from "@/services/websites";
import { createBuild, listRecentBuilds } from "@/services/compatData";
import type { CompatBrowserSpec } from "@/types/database";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const MAX_BUILDS_RETURNED = 20;
const MAX_BROWSERS = 10;

function isValidBrowserSpec(x: any): x is CompatBrowserSpec {
  return (x &&
  typeof x === "object" &&
  (x.engine === "chromium" || x.engine === "firefox" || x.engine === "webkit") &&
  typeof x.name === "string" &&
  x.name.length > 0 &&
  typeof x.viewport === "string" &&
  /^\d{2,5}x\d{2,5}$/.test(x.viewport) && (x.device === undefined || typeof x.device === "string"));
}

export async function POST(req: Request, props: Ctx) {
  const params = await props.params;
  // Backend-aware auth check (Supabase or NextAuth via AUTH_BACKEND).
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Resolve the website through the backend-aware service layer.
  const website = await getWebsite(params.id);
  if (!website) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  let body: any = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const browsers: CompatBrowserSpec[] = Array.isArray(body?.browsers)
    ? body.browsers.filter(isValidBrowserSpec)
    : [];

  if (browsers.length === 0) {
    return NextResponse.json(
      { error: "Provide at least one valid browser spec" },
      { status: 400 }
    );
  }
  if (browsers.length > MAX_BROWSERS) {
    return NextResponse.json(
      { error: `Too many browsers (max ${MAX_BROWSERS} per build)` },
      { status: 400 }
    );
  }

  // Resolve target URL — default to the website's base_url, allow explicit
  // override for staging. Reject unrelated hostnames.
  let targetUrl: string = website.base_url;
  if (typeof body?.targetUrl === "string" && body.targetUrl.length > 0) {
    const allowed = new Set<string>();
    try {
      allowed.add(new URL(website.base_url).hostname);
    } catch {}
    if (website.staging_url) {
      try {
        allowed.add(new URL(website.staging_url).hostname);
      } catch {}
    }
    try {
      const u = new URL(body.targetUrl);
      if (!allowed.has(u.hostname)) {
        return NextResponse.json(
          { error: "targetUrl must match base_url or staging_url host" },
          { status: 400 }
        );
      }
      targetUrl = u.toString();
    } catch {
      return NextResponse.json(
        { error: "Invalid targetUrl" },
        { status: 400 }
      );
    }
  }

  const created = await createBuild({
    websiteId: website.id,
    userId: user.id,
    targetUrl,
    browsers,
  });

  return NextResponse.json({ ok: true, build: created });
}

export async function GET(_req: Request, props: Ctx) {
  const params = await props.params;
  // Backend-aware auth.
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // Backend-aware compat-build list — Supabase or MSSQL via USE_MSSQL.
  const builds = await listRecentBuilds(params.id, MAX_BUILDS_RETURNED);
  return NextResponse.json({ builds });
}
