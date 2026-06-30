/**
 * DELETE /api/exclusion-rules/[id]
 *
 * Removes one user-defined exclusion rule. CASCADE on
 * exclusion_matches.rule_id wipes the historic match audit too.
 */
import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/auth";
import { deleteRule } from "@/services/exclusionRules";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

export async function DELETE(_req: Request, props: Ctx) {
  const unauth = await requireApiAuth();
  if (unauth) return unauth;
  const { id } = await props.params;
  const idNum = Number(id);
  if (!Number.isFinite(idNum)) {
    return NextResponse.json({ error: "Invalid id" }, { status: 400 });
  }
  try {
    await deleteRule(idNum);
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "delete failed" },
      { status: 500 }
    );
  }
}
