/**
 * NextAuth flavour of the middleware auth gate.
 *
 * Mirrors `lib/supabase/middleware.ts::updateSession` but checks the
 * NextAuth JWT cookie instead of the Supabase session. Used when
 * `AUTH_BACKEND=nextauth`.
 *
 * Why this exists:
 *   The dashboard layout already calls `requireAuthUser()` (server-side),
 *   which redirects unauthenticated requests. But without a middleware
 *   gate, every dashboard render still runs through layout code first
 *   — wasted work. More importantly, when this gate is missing, a
 *   stale Supabase session cookie can let the OLD middleware "approve"
 *   a request that the new NextAuth-aware layout then rejects, causing
 *   a /dashboard ↔ /login redirect loop.
 *
 * `getToken` decodes & verifies the JWT using NEXTAUTH_SECRET. It runs
 * in the edge runtime — no DB access — so it stays fast.
 */
import { getToken } from "next-auth/jwt";
import { NextResponse, type NextRequest } from "next/server";

export async function updateSessionNextAuth(
  request: NextRequest
): Promise<NextResponse> {
  const pathname = request.nextUrl.pathname;
  const isDashboard = pathname.startsWith("/dashboard");
  const isLogin = pathname === "/login";

  // Fast path: routes that don't gate on auth never decode the JWT.
  if (!isDashboard && !isLogin) {
    return NextResponse.next();
  }

  const token = await getToken({
    req: request,
    secret: process.env.NEXTAUTH_SECRET ?? process.env.AUTH_SECRET,
    // NextAuth v5 uses `authjs.session-token` by default (or
    // `__Secure-authjs.session-token` in HTTPS production). getToken
    // resolves both automatically when `secureCookie` matches.
    secureCookie: request.nextUrl.protocol === "https:",
  });
  const isAuthed = !!token?.sub;

  if (isDashboard && !isAuthed) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }

  if (isLogin && isAuthed) {
    const url = request.nextUrl.clone();
    url.pathname = "/dashboard";
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}
