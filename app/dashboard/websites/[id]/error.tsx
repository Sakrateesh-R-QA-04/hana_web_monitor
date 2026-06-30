"use client";

import Link from "next/link";
import { useEffect } from "react";
import { AlertTriangle, RefreshCcw, ChevronLeft } from "lucide-react";

/**
 * Error boundary for /dashboard/websites/[id]. Without this, any thrown
 * Supabase error renders as the bare PostgrestError object in the dev
 * overlay (`{code, details, hint, message}`) — useful for us, opaque
 * for the user.
 *
 * This component:
 *   1. Logs the full error to the browser console (so devs can copy it).
 *   2. Shows code/message in a friendly card with retry + back actions.
 *   3. Adds plain-English remediation text for the codes we know about
 *      — 57014 (statement timeout) and PGRST202 (RPC not in schema cache).
 */
export default function WebsiteDetailError({
  error,
  reset,
}: {
  error: Error & { digest?: string; code?: string; details?: string; hint?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Surface the structured error so it's copy-pasteable from devtools.
    // eslint-disable-next-line no-console
    console.error("[website-detail] error:", {
      message: error.message,
      code: error.code,
      details: error.details,
      hint: error.hint,
      digest: error.digest,
      stack: error.stack,
    });
  }, [error]);

  const code = error.code ?? "";
  const isTimeout = code === "57014";
  const isMissingRpc = code === "PGRST202";

  return (
    <div className="space-y-4">
      <Link
        href="/dashboard/websites"
        className="inline-flex items-center gap-1 text-xs text-[color:var(--muted)] hover:underline"
      >
        <ChevronLeft size={12} /> Websites
      </Link>

      <div className="card p-6 border-l-4 border-l-down">
        <div className="flex items-start gap-3">
          <AlertTriangle size={22} className="text-down shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-semibold">Couldn't load this website</h2>
            <p className="mt-1 text-sm text-[color:var(--muted)]">
              {error.message || "An unknown error occurred."}
            </p>

            {(code || error.hint || error.details) && (
              <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs font-mono">
                {code && (
                  <>
                    <dt className="text-[color:var(--muted)]">code</dt>
                    <dd>{code}</dd>
                  </>
                )}
                {error.hint && (
                  <>
                    <dt className="text-[color:var(--muted)]">hint</dt>
                    <dd>{error.hint}</dd>
                  </>
                )}
                {error.details && (
                  <>
                    <dt className="text-[color:var(--muted)]">details</dt>
                    <dd>{error.details}</dd>
                  </>
                )}
              </dl>
            )}

            {isTimeout && (
              <div className="mt-4 rounded-md border border-warn/30 bg-warn/5 p-3 text-sm">
                <strong>Statement timeout (57014).</strong> A query took longer
                than 8 seconds and Postgres killed it. Make sure migrations
                012, 013, 014, and 015 are applied in Supabase, then run{" "}
                <code className="font-mono text-xs">
                  NOTIFY pgrst, 'reload schema';
                </code>{" "}
                in the SQL editor.
              </div>
            )}
            {isMissingRpc && (
              <div className="mt-4 rounded-md border border-warn/30 bg-warn/5 p-3 text-sm">
                <strong>RPC not found (PGRST202).</strong> A Postgres function
                referenced by the page hasn't been created yet. Apply the
                pending migration in{" "}
                <code className="font-mono text-xs">
                  supabase/migrations/
                </code>{" "}
                and run{" "}
                <code className="font-mono text-xs">
                  NOTIFY pgrst, 'reload schema';
                </code>
                .
              </div>
            )}

            <div className="mt-4 flex gap-2">
              <button
                onClick={() => reset()}
                className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-[color:var(--bg)]"
              >
                <RefreshCcw size={14} /> Try again
              </button>
              <Link
                href="/dashboard/websites"
                className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-[color:var(--bg)]"
              >
                Back to websites
              </Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
