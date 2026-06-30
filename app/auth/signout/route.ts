/**
 * Backend-aware sign-out endpoint.
 *
 * Routes through whichever auth backend is active (Supabase or
 * NextAuth) and redirects to /login. The redirect goes through a
 * GET response on a 303 so browsers POST → GET correctly without
 * resubmitting the form.
 */
import { NextResponse } from "next/server";
import { AUTH_BACKEND } from "@/lib/auth";

export async function POST(req: Request) {
  const origin = new URL(req.url).origin;

  if (AUTH_BACKEND === "nextauth") {
    // NextAuth's signOut() clears the session cookie. We do it via
    // its server-side helper rather than calling the client-side
    // helper (the latter requires being on a client component).
    const { signOut } = await import("@/auth");
    await signOut({ redirect: false });
  } else {
    // Supabase Auth — original behaviour.
    const { createClient } = await import("@/lib/supabase/server");
    const sb = await createClient();
    await sb.auth.signOut();
  }

  return NextResponse.redirect(new URL("/login", origin), { status: 303 });
}
