"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle, RefreshCcw } from "lucide-react";

/**
 * Error boundary for /dashboard/logs. Mirrors the website-detail one —
 * surfaces Supabase error code/hint instead of letting the page render
 * empty (which previously hid 57014 timeouts and missing-index issues).
 */
export default function LogsError({
  error,
  reset,
}: {
  error: Error & {
    digest?: string;
    code?: string;
    details?: string | null;
    hint?: string | null;
  };
  reset: () => void;
}) {
  useEffect(() => {
    // eslint-disable-next-line no-console
    console.error("[logs] error:", {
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

  return (
    <div className="space-y-4">
      <div className="card p-6 border-l-4 border-l-down">
        <div className="flex items-start gap-3">
          <AlertTriangle size={22} className="text-down shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-semibold">Couldn&apos;t load logs</h2>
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
                <strong>Statement timeout (57014).</strong> The query took
                longer than 8 seconds. Make sure migration 020 is applied
                (it restores the <code>logs_checked_at_desc_idx</code> index
                that the global Logs page needs), then run{" "}
                <code className="font-mono text-xs">
                  NOTIFY pgrst, &apos;reload schema&apos;;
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
                href="/dashboard"
                className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-[color:var(--bg)]"
              >
                Back to dashboard
              </Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
