/**
 * GET /api/websites/[id]/compat/[buildId]
 *   Fetch a single compat build with signed screenshot URLs (1-hour TTL).
 *   Used both for polling (while status is queued/running) and for the
 *   final results view.
 */
import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/auth";
import { getSignedUrl } from "@/lib/storage";
import { getBuildById } from "@/services/compatData";
import type { CompatScreenshot } from "@/types/database";

export const dynamic = "force-dynamic";

const BUCKET = "compat-screenshots";
const SIGNED_URL_TTL_SECONDS = 60 * 60; // 1 hour

type Ctx = { params: Promise<{ id: string; buildId: string }> };

export async function GET(_req: Request, props: Ctx) {
  const params = await props.params;
  // Backend-aware auth (Supabase or NextAuth).
  const unauth = await requireApiAuth();
  if (unauth) return unauth;

  // Backend-aware compat-build read — USE_MSSQL picks the impl.
  const build = await getBuildById(params.id, params.buildId);
  if (!build) {
    return NextResponse.json({ error: "Build not found" }, { status: 404 });
  }

  // Sign screenshot paths so the client can render them without exposing
  // the storage credentials. Backend-aware via lib/storage —
  // STORAGE_BACKEND picks Supabase CDN URLs or our own /api/storage/*
  // route with HMAC signatures.
  const screenshots = (build.screenshots ?? []) as CompatScreenshot[];
  const signed = await Promise.all(
    screenshots.map(async (s) => {
      if (!s.storage_path) return { ...s, signed_url: null };
      const url = await getSignedUrl(
        BUCKET,
        s.storage_path,
        SIGNED_URL_TTL_SECONDS
      );
      return { ...s, signed_url: url };
    })
  );

  return NextResponse.json({
    build: {
      ...build,
      screenshots: signed,
    },
  });
}
