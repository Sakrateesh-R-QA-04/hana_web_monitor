import { NextResponse } from "next/server";
import { deleteRoute, updateRoute } from "@/services/routes";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: Request, props: Ctx) {
  const params = await props.params;
  try {
    const body = await req.json();
    const route = await updateRoute(params.id, body);
    return NextResponse.json({ route });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? "Error" }, { status: 400 });
  }
}

export async function DELETE(_req: Request, props: Ctx) {
  const params = await props.params;
  try {
    await deleteRoute(params.id);
    return NextResponse.json({ ok: true });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? "Error" }, { status: 500 });
  }
}
