/**
 * Backend-aware auth helpers.
 *
 * The codebase has ~25 places that call `sb.auth.getUser()` to gate
 * server components and API routes. Phase 2 swaps the auth provider
 * via the AUTH_BACKEND env var:
 *
 *   AUTH_BACKEND=supabase   (default)  →  Supabase Auth via @supabase/ssr
 *   AUTH_BACKEND=nextauth              →  NextAuth.js v5 + dbo.hwm_users table
 *
 * Same flag pattern as USE_MSSQL — read once at module load, no
 * runtime mode switching. Restart the dev server to flip.
 *
 * Public helpers:
 *   * `getCurrentUser()` — returns { id, email } or null. Use anywhere
 *     you need to know who's signed in.
 *   * `requireAuthUser()` — same, but redirects to /login (or returns
 *     a 401 JSON response) if the user isn't signed in. The exact
 *     behaviour depends on the calling context (server component vs
 *     route handler) — pass `{ asJson: true }` for the JSON path.
 *
 * Existing callers using `sb.auth.getUser()` directly continue to
 * work because Supabase Auth is still active when AUTH_BACKEND is
 * unset or "supabase". Phase 4 cleanup will sweep through and replace
 * each call site with `requireAuthUser()`; until then both paths
 * coexist.
 */
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";

const BACKEND = (process.env.AUTH_BACKEND ?? "supabase").toLowerCase();
export const AUTH_BACKEND: "supabase" | "nextauth" =
  BACKEND === "nextauth" ? "nextauth" : "supabase";

if (process.env.NODE_ENV !== "production") {
  console.log(`[auth] using ${AUTH_BACKEND}`);
}

export interface AuthUser {
  id: string;
  email: string | null;
  name?: string | null;
}

/**
 * Get the currently signed-in user. Returns null when nobody is.
 * Backend-routed via AUTH_BACKEND.
 */
export async function getCurrentUser(): Promise<AuthUser | null> {
  if (AUTH_BACKEND === "nextauth") {
    // Imported dynamically so test / one-shot scripts that never sign
    // in don't pay the import cost.
    const { auth } = await import("@/auth");
    const session = await auth();
    if (!session?.user) return null;
    // NextAuth's session.user is { id?, email?, name? } in our config.
    const u = session.user as {
      id?: string;
      email?: string | null;
      name?: string | null;
    };
    if (!u.id) return null;
    return { id: u.id, email: u.email ?? null, name: u.name ?? null };
  }

  // Supabase Auth — original behaviour.
  const { createClient } = await import("@/lib/supabase/server");
  const sb = await createClient();
  const { data } = await sb.auth.getUser();
  if (!data.user) return null;
  return {
    id: data.user.id,
    email: data.user.email ?? null,
    name: data.user.user_metadata?.name ?? null,
  };
}

/**
 * Get the current user OR force the caller into the unauthenticated
 * branch. By default redirects (server-component pattern). Pass
 * `{ asJson: true }` from API route handlers to get a 401 JSON
 * response instead of a redirect.
 *
 * Returns the user when authenticated, never returns when not — the
 * redirect / JSON response throws via Next's NEXT_REDIRECT or the
 * caller's `return` chain.
 */
export async function requireAuthUser(opts?: {
  asJson?: false;
}): Promise<AuthUser>;
export async function requireAuthUser(opts: {
  asJson: true;
}): Promise<AuthUser | NextResponse>;
export async function requireAuthUser(
  opts: { asJson?: boolean } = {}
): Promise<AuthUser | NextResponse> {
  const user = await getCurrentUser();
  if (user) return user;
  if (opts.asJson) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  redirect("/login");
}

/**
 * API-route-friendly auth gate. Returns null when authenticated (caller
 * continues normally), or a 401 NextResponse when not.
 *
 * Replaces the per-file `requireApiAuth` helpers that each API route
 * used to define inline. Centralised here so flipping the auth backend
 * is a one-flag change instead of editing every endpoint.
 *
 * Example:
 *   const unauth = await requireApiAuth();
 *   if (unauth) return unauth;
 *   // ... continue with the authenticated request
 */
export async function requireApiAuth(): Promise<NextResponse | null> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return null;
}
