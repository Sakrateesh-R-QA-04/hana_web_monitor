/**
 * POST /api/websites/[id]/sync-rules
 *
 * Manually fetch + parse + replace this website's rules.csv content.
 * Mirrors what the auto-sync hook does, exposed as a one-click action
 * from the Redirection-logs card on the website detail page.
 *
 * Response: { ok, status, url, ruleCount, error }
 */
import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/auth";
import { fetchAndStoreRulesCsv } from "@/services/redirectRulesCsv";
import { db } from "@/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_req: Request, props: Ctx) {
  const unauth = await requireApiAuth();
  if (unauth) return unauth;
  const { id } = await props.params;

  const website = await db
    .selectFrom("hwm_websites")
    .select(["id", "base_url"])
    .where("id", "=", id)
    .executeTakeFirst();
  if (!website) {
    return NextResponse.json({ error: "Website not found" }, { status: 404 });
  }

  try {
    const result = await fetchAndStoreRulesCsv(website.id, website.base_url);
    return NextResponse.json({
      ok: result.status === "ok",
      status: result.status,
      url: result.url,
      ruleCount: result.rules.length,
      error: result.error,
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "sync failed" },
      { status: 500 }
    );
  }
}
