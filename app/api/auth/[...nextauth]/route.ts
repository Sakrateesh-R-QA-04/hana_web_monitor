/**
 * NextAuth.js v5 catch-all route handler.
 *
 * Exposes the standard NextAuth endpoints under /api/auth/* :
 *   GET  /api/auth/session     — current session (used by useSession)
 *   POST /api/auth/signin/credentials  — credentials submit
 *   POST /api/auth/signout
 *   GET  /api/auth/csrf
 *   GET  /api/auth/providers
 *   GET  /api/auth/callback/*  — OAuth callbacks (none today, ready
 *                                if we add Google / GitHub later)
 *
 * NextAuth handles all the cookie + JWT plumbing; we just re-export
 * its handlers from auth.ts.
 */
import { handlers } from "@/auth";

export const GET = handlers.GET;
export const POST = handlers.POST;
