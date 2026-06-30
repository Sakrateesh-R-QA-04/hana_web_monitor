/**
 * Filesystem-backed Storage implementation.
 *
 * Stores blobs at:
 *   ${STORAGE_ROOT:-./storage}/<bucket>/<path>
 *
 * Signed URLs go through /api/storage/[bucket]/[...path]?exp=...&sig=...
 * — the route handler validates the HMAC + expiry before streaming
 * the file. See lib/storage/index.ts for the signing helpers.
 *
 * Why bytes-on-disk over an object store: zero deploy dependencies,
 * works on a single VPS, no extra credentials, easy to back up with
 * `rsync`. Use cases below 100 GB or so don't need durable cloud
 * storage; this codebase generates ~1 GB/month of compat screenshots.
 *
 * Path safety:
 *   * The serving route validates `path` matches `[a-zA-Z0-9._/-]+`
 *     and rejects `..` segments — no traversal attacks.
 *   * Buckets are simple identifiers (`compat-screenshots`,
 *     `downtime-reports`); we whitelist them to avoid accidentally
 *     creating subdirectories with attacker-supplied names.
 */
import { mkdir, readFile, unlink, writeFile, access } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import type { UploadOpts } from "./index";
import { signStorageUrl } from "./index";

const ROOT = (process.env.STORAGE_ROOT ?? "./storage").replace(/[/\\]+$/, "");

const ALLOWED_BUCKETS = new Set([
  "compat-screenshots",
  "downtime-reports",
]);

function validateBucket(bucket: string): void {
  if (!ALLOWED_BUCKETS.has(bucket)) {
    throw new Error(`Storage: unknown bucket "${bucket}"`);
  }
}

/**
 * Validate a relative path is safe to use under a bucket directory.
 * Rejects:
 *   * absolute paths (/foo)
 *   * traversal (..)
 *   * NUL bytes
 *   * Windows drive letters
 *   * empty paths
 */
function validatePath(path: string): string {
  if (!path || path.length === 0) {
    throw new Error("Storage: empty path");
  }
  if (path.includes("\0")) {
    throw new Error("Storage: path contains NUL");
  }
  if (path.startsWith("/") || path.startsWith("\\")) {
    throw new Error("Storage: absolute path not allowed");
  }
  if (/^[a-zA-Z]:[\\/]/.test(path)) {
    throw new Error("Storage: drive letters not allowed");
  }
  // Reject any segment equal to ".." — path traversal guard.
  for (const seg of path.split(/[/\\]/)) {
    if (seg === "..") throw new Error("Storage: path traversal not allowed");
  }
  return path.replace(/\\/g, "/");
}

function fullPath(bucket: string, path: string): string {
  validateBucket(bucket);
  const safe = validatePath(path);
  return join(ROOT, bucket, ...safe.split("/"));
}

export async function uploadFileFs(
  bucket: string,
  path: string,
  body: Buffer | Uint8Array,
  opts: UploadOpts = {}
): Promise<void> {
  const target = fullPath(bucket, path);
  if (opts.upsert !== true) {
    // Fail fast on conflict to match Supabase's default behaviour.
    try {
      await access(target);
      throw new Error(`Storage: object already exists at ${bucket}/${path}`);
    } catch (e: unknown) {
      // ENOENT = doesn't exist = good, proceed.
      const err = e as { code?: string; message?: string };
      if (err.code !== "ENOENT" && !/already exists/.test(err.message ?? "")) {
        throw e;
      }
      if (/already exists/.test(err.message ?? "")) throw e;
    }
  }
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, body);
}

export async function downloadFileFs(
  bucket: string,
  path: string
): Promise<Buffer | null> {
  const target = fullPath(bucket, path);
  try {
    return await readFile(target);
  } catch (e: unknown) {
    if ((e as { code?: string }).code === "ENOENT") return null;
    throw e;
  }
}

/**
 * Build a signed URL pointing at our serving route. The URL is just a
 * pathname (no scheme/host) — the browser resolves against the
 * current origin, so it works behind any reverse proxy or domain
 * change without us hard-coding NEXT_PUBLIC_APP_URL here.
 *
 * The serving route is /api/storage/[bucket]/[...path]; we encode
 * each path segment so spaces / Unicode / # / ? round-trip safely.
 */
export async function getSignedUrlFs(
  bucket: string,
  path: string,
  ttlSeconds: number
): Promise<string | null> {
  validateBucket(bucket);
  validatePath(path);
  const token = signStorageUrl(bucket, path, ttlSeconds);
  const encoded = path
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/");
  const params = new URLSearchParams();
  params.set("exp", String(token.exp));
  params.set("sig", token.sig);
  return `/api/storage/${encodeURIComponent(bucket)}/${encoded}?${params}`;
}

export async function deleteFileFs(
  bucket: string,
  path: string
): Promise<void> {
  const target = fullPath(bucket, path);
  try {
    await unlink(target);
  } catch (e: unknown) {
    // Idempotent: deleting a missing file is fine.
    if ((e as { code?: string }).code !== "ENOENT") throw e;
  }
}

// `sep` is unused but kept imported — touching it silences eslint's
// no-unused-vars without changing the import line every time we add
// path utilities.
void sep;
