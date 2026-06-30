/**
 * GET /api/seo/notifications?since=<unix-ms>
 *
 * Server-rendered feed for the bell-icon dropdown in the dashboard
 * sidebar (`components/SeoNotifications.tsx`). The component fetches
 * this on mount + on a 20s interval when the page is visible.
 *
 * Replaces the browser-side Supabase realtime channel + direct table
 * reads, so the component works against any AUTH_BACKEND / USE_MSSQL
 * combination. Auth is enforced via `requireApiAuth`.
 *
 * Query params:
 *   - `since` (optional, unix ms) — only return audits with
 *     `finished_at > since`. Defaults to "24h ago".
 *
 * Response:
 *   {
 *     websites: { id: string; name: string }[],
 *     audits:   SeoAuditRow[],
 *     serverTime: string  // ISO — clients echo back next time so
 *                         // bounded windows can advance without clock
 *                         // drift between client and server.
 *   }
 */
import { NextResponse, type NextRequest } from "next/server";
import { requireApiAuth } from "@/lib/auth";
import { listWebsiteNames } from "@/services/dashboardData";
import { listFinishedAuditsSince } from "@/services/seoData";

export const dynamic = "force-dynamic";

const DEFAULT_LOOKBACK_MS = 24 * 60 * 60 * 1000;

export async function GET(req: NextRequest) {
  const unauth = await requireApiAuth();
  if (unauth) return unauth;

  const sinceMs = Number(req.nextUrl.searchParams.get("since"));
  const sinceIso = Number.isFinite(sinceMs)
    ? new Date(sinceMs).toISOString()
    : new Date(Date.now() - DEFAULT_LOOKBACK_MS).toISOString();

  // Fetch websites + finished audits in parallel — both are tiny.
  const [websites, audits] = await Promise.all([
    listWebsiteNames(),
    listFinishedAuditsSince(sinceIso, 20),
  ]);

  return NextResponse.json({
    websites,
    audits,
    serverTime: new Date().toISOString(),
  });
}
