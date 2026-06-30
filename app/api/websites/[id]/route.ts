import { NextResponse } from "next/server";
import {
  deleteWebsite,
  getWebsite,
  updateWebsite,
  websiteUpdateSchema,
} from "@/services/websites";
import { requireApiAuth } from "@/lib/auth";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, props: Ctx) {
  const unauth = await requireApiAuth();
  if (unauth) return unauth;
  const params = await props.params;
  try {
    const website = await getWebsite(params.id);
    if (!website)
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ website });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? "Error" }, { status: 500 });
  }
}

export async function PATCH(req: Request, props: Ctx) {
  const unauth = await requireApiAuth();
  if (unauth) return unauth;
  const params = await props.params;
  try {
    const body = await req.json();
    // Partial-zod validation — applies the same URL normalisation /
    // redirect-map parsing as the create flow. Without this the raw
    // textarea string for redirect_map would hit Supabase as a string
    // and fail jsonb insertion.
    const parsed = websiteUpdateSchema.parse(body);
    const website = await updateWebsite(params.id, parsed);
    return NextResponse.json({ website });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? "Error" }, { status: 400 });
  }
}

export async function DELETE(_req: Request, props: Ctx) {
  const unauth = await requireApiAuth();
  if (unauth) return unauth;
  const params = await props.params;
  try {
    await deleteWebsite(params.id);
    return NextResponse.json({ ok: true });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? "Error" }, { status: 500 });
  }
}
