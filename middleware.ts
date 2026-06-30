import type { NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";
import { updateSessionNextAuth } from "@/lib/auth/middleware-nextauth";

// Backend-aware middleware. The flag is read once at module-load
// time — same pattern as `lib/auth.ts` and `lib/backend.ts`. Restart
// the dev server to flip auth backends.
const AUTH_BACKEND = (process.env.AUTH_BACKEND ?? "supabase").toLowerCase();

export async function middleware(req: NextRequest) {
  if (AUTH_BACKEND === "nextauth") {
    return updateSessionNextAuth(req);
  }
  return updateSession(req);
}

export const config = {
  matcher: [
    // Run on everything except static assets, images, favicon, and API cron
    "/((?!_next/static|_next/image|favicon.ico|api/cron|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
