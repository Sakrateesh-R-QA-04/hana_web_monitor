/**
 * Serving route for filesystem-backed Storage objects.
 *
 *   GET /api/storage/<bucket>/<path>?exp=<unix>&sig=<hmac>
 *
 * The signature + expiry guarantee tamper-evidence and time-bounding —
 * see lib/storage/index.ts::signStorageUrl. Both must validate before
 * we stream the file.
 *
 * Only used when STORAGE_BACKEND=filesystem. With STORAGE_BACKEND=
 * supabase the signed URLs go directly to Supabase's CDN and never
 * touch this route.
 */
import { NextResponse, type NextRequest } from "next/server";
import { downloadFile, verifyStorageSignature } from "@/lib/storage";
import { STORAGE_BACKEND } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ bucket: string; path: string[] }> };

/** Best-effort content-type guess from the file extension. */
function contentTypeFor(path: string): string {
  const ext = path.toLowerCase().split(".").pop();
  switch (ext) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    case "pdf":
      return "application/pdf";
    case "json":
      return "application/json";
    case "html":
      return "text/html";
    case "txt":
      return "text/plain";
    default:
      return "application/octet-stream";
  }
}

export async function GET(req: NextRequest, ctx: Ctx) {
  // The route only makes sense for the filesystem backend. If we got
  // here while configured for Supabase, that's a misconfiguration —
  // bail with a clear error rather than serving from the wrong place.
  if (STORAGE_BACKEND !== "filesystem") {
    return NextResponse.json(
      { error: "Storage route is only active when STORAGE_BACKEND=filesystem" },
      { status: 404 }
    );
  }

  const { bucket, path: pathParts } = await ctx.params;
  const path = pathParts.map((p) => decodeURIComponent(p)).join("/");

  const exp = Number(req.nextUrl.searchParams.get("exp"));
  const sig = req.nextUrl.searchParams.get("sig") ?? "";

  if (!sig || !Number.isFinite(exp)) {
    return NextResponse.json(
      { error: "Missing signature" },
      { status: 400 }
    );
  }

  if (!verifyStorageSignature(bucket, path, exp, sig)) {
    return NextResponse.json(
      { error: "Invalid or expired signature" },
      { status: 403 }
    );
  }

  const buf = await downloadFile(bucket, path);
  if (!buf) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  return new Response(buf as unknown as BodyInit, {
    status: 200,
    headers: {
      "content-type": contentTypeFor(path),
      // Re-served URLs cache for the remaining TTL window. Browsers /
      // Slack / Chrome's prefetch all benefit; the signature ensures
      // a stale cached copy can't outlive the URL's expiry.
      "cache-control": "private, max-age=300",
    },
  });
}
