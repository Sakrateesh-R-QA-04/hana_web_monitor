import { NextResponse } from "next/server";
import { z } from "zod";
import { addRoute, listRoutes } from "@/services/routes";
import { requireApiAuth } from "@/lib/auth";

type Ctx = { params: Promise<{ id: string }> };

const addSchema = z.object({
  path: z.string().min(1).max(500),
});

export async function GET(_req: Request, props: Ctx) {
  const unauth = await requireApiAuth();
  if (unauth) return unauth;
  const params = await props.params;
  try {
    const routes = await listRoutes(params.id);
    return NextResponse.json({ routes });
  } catch (e: any) {
    const msg = e?.message ?? "Error";
    const status = msg === "NotFound" ? 404 : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}

export async function POST(req: Request, props: Ctx) {
  const unauth = await requireApiAuth();
  if (unauth) return unauth;
  const params = await props.params;
  try {
    const body = addSchema.parse(await req.json());
    const route = await addRoute(params.id, body.path);
    return NextResponse.json({ route }, { status: 201 });
  } catch (e: any) {
    const msg = e?.message ?? "Error";
    const status = msg === "NotFound" ? 404 : 400;
    return NextResponse.json({ error: msg }, { status });
  }
}
