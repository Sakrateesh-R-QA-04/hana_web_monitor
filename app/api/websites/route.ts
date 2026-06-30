import { NextResponse } from "next/server";
import {
  createWebsite,
  getWebsiteByBaseUrl,
  listWebsites,
  websiteInputSchema,
} from "@/services/websites";
import { requireApiAuth } from "@/lib/auth";

export async function GET() {
  const unauth = await requireApiAuth();
  if (unauth) return unauth;
  try {
    const websites = await listWebsites();
    return NextResponse.json({ websites });
  } catch (e: any) {
    const msg = e?.message ?? "Failed to list websites";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const unauth = await requireApiAuth();
  if (unauth) return unauth;
  try {
    const body = await req.json();
    const parsed = websiteInputSchema.parse(body);

    // Reject duplicates clearly instead of letting them through —
    // we have no DB-level UNIQUE on base_url today (see the bulk
    // import comment). Same dedupe logic the bulk-import flow uses.
    const existing = await getWebsiteByBaseUrl(parsed.base_url);
    if (existing) {
      return NextResponse.json(
        {
          error: `A website with this base URL already exists ("${existing.name}").`,
          existing: { id: existing.id, name: existing.name },
        },
        { status: 409 }
      );
    }

    const website = await createWebsite(parsed);
    return NextResponse.json({ website }, { status: 201 });
  } catch (e: any) {
    const msg = e?.message ?? "Failed to create website";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
