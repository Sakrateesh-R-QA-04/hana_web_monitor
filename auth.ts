/**
 * NextAuth.js v5 configuration — Phase 2 of the Supabase migration.
 *
 * Replaces Supabase Auth (GoTrue + JWT) with self-hosted credentials
 * authentication backed by the local `users` table. Sessions are JWTs
 * signed with NEXTAUTH_SECRET, kept in HTTP-only cookies; no separate
 * auth server required.
 *
 * Activation: read by `lib/supabase/server.ts::createClient` and the
 * various API routes that currently call `sb.auth.getUser()`. Phase 2
 * lands a `requireAuthUser()` helper that delegates to NextAuth when
 * AUTH_BACKEND=nextauth, otherwise falls through to Supabase Auth.
 *
 * To create the first user:
 *   npm run users:create -- --email=admin@example.com --password='...'
 *
 * Required env:
 *   NEXTAUTH_SECRET   — random 32-byte string. Generate with:
 *                       openssl rand -base64 32
 *   AUTH_BACKEND      — "nextauth" to switch over; "supabase" or unset
 *                       keeps the existing Supabase Auth path active.
 */
import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import bcrypt from "bcrypt";
import { db } from "@/db";

export const { handlers, signIn, signOut, auth } = NextAuth({
  // JWT strategy: session lives in a signed HTTP-only cookie. No DB
  // session table needed — keeps the schema small and avoids a
  // round-trip to validate every request.
  session: { strategy: "jwt" },

  // Custom sign-in page so users see the existing Hana branding rather
  // than NextAuth's default form.
  pages: { signIn: "/login" },

  // Trust proxy headers if you deploy behind a reverse proxy.
  trustHost: true,

  providers: [
    Credentials({
      name: "Email + password",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(creds) {
        const email = String(creds?.email ?? "").trim().toLowerCase();
        const password = String(creds?.password ?? "");
        if (!email || !password) return null;

        const user = await db
          .selectFrom("hwm_users")
          .select(["id", "email", "name", "password_hash"])
          .where("email", "=", email)
          .executeTakeFirst();
        if (!user) return null;

        const ok = await bcrypt.compare(password, user.password_hash);
        if (!ok) return null;

        // Returning shapes here become the JWT payload. Keep it small —
        // anything bigger lives in the DB and gets fetched per-request
        // by the page (we already have getWebsite, etc.).
        return {
          id: user.id,
          email: user.email,
          name: user.name ?? null,
        };
      },
    }),
  ],

  callbacks: {
    // Persist `id` from authorize() into the JWT so server components
    // and API routes can read the user_id without another DB call.
    async jwt({ token, user }) {
      if (user) {
        token.id = (user as { id: string }).id;
      }
      return token;
    },
    async session({ session, token }) {
      if (token.id && session.user) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (session.user as any).id = token.id;
      }
      return session;
    },
  },
});
