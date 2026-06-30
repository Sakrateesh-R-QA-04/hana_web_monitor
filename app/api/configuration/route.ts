/**
 * Global application configuration.
 *
 * GET  /api/configuration            → { slack_webhook_url }
 * PUT  /api/configuration            → { ok: true }
 *   Body: { slack_webhook_url: string | null }
 *
 * Backed by dbo.hwm_app_settings (USE_MSSQL=1 only). When the scheduler
 * service indicates app_settings isn't available, the GET returns
 * an empty config and the PUT returns 503.
 *
 * Auth: requires an authenticated session.
 */
import { NextResponse, type NextRequest } from "next/server";
import { requireApiAuth } from "@/lib/auth";
import {
  getSetting,
  setSetting,
  APP_SETTINGS_AVAILABLE,
} from "@/services/appSettings";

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

export async function GET() {
  const unauth = await requireApiAuth();
  if (unauth) return unauth;

  if (!APP_SETTINGS_AVAILABLE) {
    return NextResponse.json({
      slack_webhook_url: null,
      available: false,
    });
  }

  try {
    const slack = await getSetting("slack_webhook_url");
    return NextResponse.json({
      slack_webhook_url: slack,
      available: true,
    });
  } catch (e) {
    return NextResponse.json(
      { error: (e as Error).message ?? "Failed to read configuration" },
      { status: 500 }
    );
  }
}

export async function PUT(req: NextRequest) {
  const unauth = await requireApiAuth();
  if (unauth) return unauth;

  if (!APP_SETTINGS_AVAILABLE) {
    return NextResponse.json(
      { error: "Configuration store not available — set USE_MSSQL=1." },
      { status: 503 }
    );
  }

  let body: { slack_webhook_url?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  // Allow null (clears the setting) or a non-empty Slack webhook URL.
  const raw = body.slack_webhook_url;
  let value: string | null;
  if (raw == null || (typeof raw === "string" && raw.trim() === "")) {
    value = null;
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!isLikelySlackWebhook(trimmed)) {
      return NextResponse.json(
        {
          error:
            "URL doesn't look like a Slack incoming webhook (expected https://hooks.slack.com/services/…).",
        },
        { status: 400 }
      );
    }
    value = trimmed;
  } else {
    return NextResponse.json(
      { error: "`slack_webhook_url` must be a string or null" },
      { status: 400 }
    );
  }

  try {
    await setSetting("slack_webhook_url", value);
    return NextResponse.json({ ok: true, slack_webhook_url: value });
  } catch (e) {
    return NextResponse.json(
      { error: (e as Error).message ?? "Failed to save configuration" },
      { status: 500 }
    );
  }
}
