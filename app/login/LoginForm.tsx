"use client";

import { useState } from "react";
import Image from "next/image";
import { useRouter, useSearchParams } from "next/navigation";
import { signIn as nextAuthSignIn } from "next-auth/react";
import { createClient } from "@/lib/supabase/client";
import { HanaLoader, HanaLoaderOverlay } from "@/components/HanaLoader";

const SUPPORT_EMAIL = process.env.NEXT_PUBLIC_SUPPORT_EMAIL ?? "";

// Read at module load — same pattern as the server-side `lib/auth.ts`.
// Note: this is the PUBLIC env var so it's available in the browser
// bundle; the server-only AUTH_BACKEND is read by the API routes.
const AUTH_BACKEND_PUBLIC = (
  process.env.NEXT_PUBLIC_AUTH_BACKEND ?? "supabase"
).toLowerCase();

export function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const nextPath = params.get("next") ?? "/dashboard";

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);

    if (AUTH_BACKEND_PUBLIC === "nextauth") {
      // NextAuth — POSTs to /api/auth/callback/credentials, sets the
      // session cookie on success. We pass `redirect: false` so we can
      // surface the error message in our own UI instead of NextAuth's
      // default redirect-with-error pattern.
      const result = await nextAuthSignIn("credentials", {
        email,
        password,
        redirect: false,
      });
      setLoading(false);
      if (result?.error) {
        // NextAuth returns "CredentialsSignin" for any auth failure
        // (intentional — doesn't leak whether email or password was
        // wrong). Translate to a user-friendly string.
        setError(
          result.error === "CredentialsSignin"
            ? "Wrong email or password."
            : result.error
        );
        return;
      }
      router.push(nextPath);
      router.refresh();
      return;
    }

    // Supabase Auth — original behaviour.
    const sb = createClient();
    const { error } = await sb.auth.signInWithPassword({ email, password });
    setLoading(false);
    if (error) {
      setError(error.message);
      return;
    }
    router.push(nextPath);
    router.refresh();
  }

  return (
    <main className="min-h-screen grid place-items-center px-4">
      <div className="card w-full max-w-sm p-6">
        <div className="flex flex-col items-center text-center mb-6">
          <Image
            src="/hana-logo.webp"
            alt="Hana"
            width={56}
            height={56}
            priority
          />
          <div className="mt-2 font-semibold">Hana Web Monitor</div>
        </div>
        <h1 className="text-xl font-semibold text-center mb-1">Sign in</h1>
        <p className="text-sm text-[color:var(--muted)] text-center mb-6">
          Hana Web Monitoring System — sign in with your issued credentials.
        </p>

        <form onSubmit={onSubmit} className="space-y-3">
          <label className="block">
            <span className="text-sm">Email</span>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 w-full rounded-md border bg-transparent px-3 py-2"
            />
          </label>
          <label className="block">
            <span className="text-sm">Password</span>
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-md border bg-transparent px-3 py-2"
            />
          </label>

          {error && <p className="text-sm text-down">{error}</p>}

          <button
            type="submit"
            disabled={loading}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-brand-600 px-3 py-2 text-white hover:bg-brand-700 disabled:opacity-60"
          >
            {loading && <HanaLoader size={14} />}
            {loading ? "Signing in…" : "Sign in"}
          </button>
        </form>
        <HanaLoaderOverlay show={loading} label="Signing in…" />

        {SUPPORT_EMAIL && (
          <p className="mt-4 text-xs text-[color:var(--muted)]">
            Need access? Contact{" "}
            <a
              href={`mailto:${SUPPORT_EMAIL}`}
              className="text-brand-600 hover:underline"
            >
              {SUPPORT_EMAIL}
            </a>
            .
          </p>
        )}
      </div>
    </main>
  );
}
