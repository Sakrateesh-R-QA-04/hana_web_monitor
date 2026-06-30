/**
 * POST /api/configuration/slack-test
 *   Body: { webhook_url?: string }
 *
 * Sends a single "test ping" message to the supplied webhook URL,
 * or to the saved global slack_webhook_url if none provided.
 *
 * Lets the user verify a Slack channel is wired up before they save
 * + wait for an incident to learn it isn't. Replaces the per-website
 * /api/websites/[id]/slack-test endpoint.
 */
import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/auth";
import { getSlackWebhookUrl, sendTestPing } from "@/services/slack";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isLikelySlackWebhook(url: string): boolean {
  try {
    const u = new URL(url);
    return (
      u.protocol === "https:" &&
      u.hostname === "hooks.slack.com" &&
      u.pathname.startsWith("/services/")
    );
  } catch {
    return false;
  }
}

export async function POST(req: Request) {
  const unauth = await requireApiAuth();
  if (unauth) return unauth;

  let body: { webhook_url?: unknown } = {};
  try {
    body = await req.json();
  } catch {
    /* empty body is fine */
  }

  // Priority: body override → saved global URL → env var.
  const override =
    typeof body?.webhook_url === "string" && body.webhook_url.trim()
      ? body.webhook_url.trim()
      : null;
  const url = override ?? (await getSlackWebhookUrl());

  if (!url) {
    return NextResponse.json(
      {
        error:
          "No Slack webhook configured. Enter one on the Configuration page or set SLACK_WEBHOOK_URL in .env.local.",
      },
      { status: 400 }
    );
  }
  if (!isLikelySlackWebhook(url)) {
    return NextResponse.json(
      {
        error:
          "URL doesn't look like a Slack incoming webhook (expected https://hooks.slack.com/services/…)",
      },
      { status: 400 }
    );
  }

  const result = await sendTestPing(url, "Hana Web Monitor");
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error ?? "Slack POST failed" },
      { status: 502 }
    );
  }
  return NextResponse.json({ ok: true });
}
