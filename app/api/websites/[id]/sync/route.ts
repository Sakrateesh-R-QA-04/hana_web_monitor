import { NextResponse } from "next/server";
import { syncSitemap } from "@/services/routes";
import { requireApiAuth } from "@/lib/auth";

type Ctx = { params: Promise<{ id: string }> };

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(_req: Request, props: Ctx) {
  const unauth = await requireApiAuth();
  if (unauth) return unauth;
  const params = await props.params;
  try {
    const result = await syncSitemap(params.id);
    return NextResponse.json({ ok: true, ...result });
  } catch (e: any) {
    const msg = e?.message ?? "Sync failed";
    const status = msg === "NotFound" ? 404 : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}
