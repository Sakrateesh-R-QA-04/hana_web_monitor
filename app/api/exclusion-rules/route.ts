/**
 * POST /api/exclusion-rules
 *
 *   { "pattern": "%/foo/%", "description": "optional", "website_id": "optional UUID" }
 *
 * Creates one user-defined exclusion rule. Returns { ok, id }.
 *
 * Authoring auth: same gate as the rest of the dashboard's mutating
 * endpoints. `created_by` is auto-filled from the authenticated user's
 * email so the audit trail is honest.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiAuth, getCurrentUser } from "@/lib/auth";
import { createRule } from "@/services/exclusionRules";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const Body = z.object({
  pattern: z.string().min(1).max(500),
  description: z.string().max(500).optional().nullable(),
  website_id: z
    .string()
    .uuid()
    .optional()
    .nullable()
    .or(z.literal("")),
});

export async function POST(req: Request) {
  const unauth = await requireApiAuth();
  if (unauth) return unauth;
  const user = await getCurrentUser();
  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(await req.json());
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Invalid body" },
      { status: 400 }
    );
  }
  try {
    const websiteId =
      body.website_id && body.website_id !== "" ? body.website_id : null;
    const result = await createRule({
      pattern: body.pattern,
      description: body.description ?? null,
      website_id: websiteId,
      created_by: user?.email ?? null,
    });
    return NextResponse.json({ ok: true, id: result.id });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "create failed" },
      { status: 500 }
    );
  }
}
