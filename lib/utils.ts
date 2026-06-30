import clsx, { type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatMs(ms: number | null | undefined) {
  if (ms == null) return "—";
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function formatPercent(n: number | null | undefined) {
  if (n == null) return "—";
  return `${n.toFixed(2)}%`;
}

/** Normalize a user-entered URL: add https:// if missing. */
export function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

/**
 * Produces a comparable dedupe key for a website URL.
 *
 *   "https://Acme.com"  and  "https://acme.com/"   → same key
 *   "https://acme.com"  and  "https://acme.com/?x=1"  → same key
 *
 * `www` and apex hosts are NOT folded together (they're technically
 * different origins). Falls back to the trimmed lowercase string if
 * URL parsing fails so we never silently lose a row.
 */
export function dedupeUrlKey(raw: string): string {
  const trimmed = (raw ?? "").trim().toLowerCase();
  if (!trimmed) return trimmed;
  const withProto = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  try {
    const u = new URL(withProto);
    const path = u.pathname.replace(/\/+$/, "");
    return `${u.protocol}//${u.hostname}${path}`;
  } catch {
    return withProto.replace(/\/+$/, "");
  }
}

/**
 * Wrap a Supabase/PostgrestError so it survives Next.js's server→client
 * error serialization. Without this, throwing the raw error object produces
 * a useless `{code, details, hint, message}` blob in the dev overlay because
 * Next strips non-Error fields.
 *
 * Usage:
 *   if (error) throw pgError(error, "context-where-it-failed");
 *
 * The thrown Error's message includes the code (e.g. "57014") so it shows
 * up in any logger or error boundary that reads `error.message`. The
 * structured fields are still attached for the error.tsx boundary to
 * read and render distinct remediation hints.
 */
export function pgError(
  err: { code?: string; message?: string; details?: string | null; hint?: string | null },
  context?: string
): Error & { code?: string; details?: string | null; hint?: string | null } {
  const code = err.code ?? "UNKNOWN";
  const ctx = context ? ` [${context}]` : "";
  const e = new Error(`${err.message ?? "Postgres error"} (code ${code})${ctx}`) as Error & {
    code?: string;
    details?: string | null;
    hint?: string | null;
  };
  e.code = err.code;
  e.details = err.details ?? null;
  e.hint = err.hint ?? null;
  return e;
}
