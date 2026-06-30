/**
 * Backend-aware blob storage.
 *
 * Phase 3 replaces Supabase Storage with a thin abstraction so the
 * code that uploads PDFs and screenshots doesn't need to change when
 * we move to filesystem / S3 / Azure Blob.
 *
 * Public API (kept tiny on purpose):
 *   * uploadFile(bucket, path, body, opts) → void
 *   * downloadFile(bucket, path)           → Buffer | null
 *   * getSignedUrl(bucket, path, ttl)      → string | null
 *   * deleteFile(bucket, path)             → void
 *
 * Backend selection — env var, read once at module load:
 *   STORAGE_BACKEND=supabase    (default)
 *   STORAGE_BACKEND=filesystem  → store on local disk under STORAGE_ROOT
 *                                 (default ./storage), serve via
 *                                 /api/storage/[bucket]/[...path] with
 *                                 a signed token (HMAC-SHA256).
 *
 * Why filesystem rather than S3/Azure first: zero deploy dependencies,
 * works in dev, works on a VPS, works in Docker. S3 / Azure Blob can
 * be added as a third impl when production needs durable off-host
 * storage.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

// ── Backend selection ────────────────────────────────────────────────
const BACKEND_RAW = (process.env.STORAGE_BACKEND ?? "supabase").toLowerCase();
export const STORAGE_BACKEND: "supabase" | "filesystem" =
  BACKEND_RAW === "filesystem" ? "filesystem" : "supabase";

if (process.env.NODE_ENV !== "production") {
  console.log(`[storage] backend = ${STORAGE_BACKEND}`);
}

// ── Public types ─────────────────────────────────────────────────────
export interface UploadOpts {
  /** MIME type. Defaults to application/octet-stream. */
  contentType?: string;
  /** When true, overwrites an existing object at the same path. Defaults
   *  to false (which throws on conflict on most backends). */
  upsert?: boolean;
}

// ── HMAC signing (filesystem backend) ────────────────────────────────
/**
 * Serving plain filesystem objects over /api/storage/* would let
 * anyone enumerate paths and download arbitrary files. We sign each
 * generated URL with HMAC-SHA256 over (bucket, path, expiresAt),
 * keyed by NEXTAUTH_SECRET (we already require it for NextAuth).
 *
 * The serving route validates the token + expiry before streaming
 * the file, so URLs we hand out are tamper-evident and time-bounded.
 */
const SIGNING_SECRET =
  process.env.STORAGE_SIGNING_SECRET ??
  process.env.NEXTAUTH_SECRET ??
  process.env.SUPABASE_SERVICE_ROLE_KEY ??
  "";

if (
  STORAGE_BACKEND === "filesystem" &&
  !SIGNING_SECRET &&
  process.env.NODE_ENV === "production"
) {
  // Refuse to start in prod without a real secret — otherwise anyone
  // could craft signed URLs.
  throw new Error(
    "STORAGE_BACKEND=filesystem requires STORAGE_SIGNING_SECRET (or NEXTAUTH_SECRET) to be set"
  );
}

export interface SignedToken {
  bucket: string;
  path: string;
  exp: number; // unix-seconds expiry
  sig: string; // base64url HMAC
}

function b64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function signStorageUrl(
  bucket: string,
  path: string,
  ttlSeconds: number
): SignedToken {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const message = `${bucket}\0${path}\0${exp}`;
  const sig = b64url(
    createHmac("sha256", SIGNING_SECRET).update(message).digest()
  );
  return { bucket, path, exp, sig };
}

export function verifyStorageSignature(
  bucket: string,
  path: string,
  exp: number,
  sig: string
): boolean {
  if (Number.isNaN(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  const expected = b64url(
    createHmac("sha256", SIGNING_SECRET)
      .update(`${bucket}\0${path}\0${exp}`)
      .digest()
  );
  // Constant-time compare to avoid timing-channel signature recovery.
  const a = Buffer.from(expected);
  const b = Buffer.from(sig);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

// ── Public functions — dispatch to the active backend ────────────────

/**
 * Upload a blob into a bucket. Creates the bucket if missing on
 * backends that support that idiom (filesystem); on Supabase the
 * bucket must already exist (we create it via SQL migration).
 */
export async function uploadFile(
  bucket: string,
  path: string,
  body: Buffer | Uint8Array,
  opts: UploadOpts = {}
): Promise<void> {
  if (STORAGE_BACKEND === "filesystem") {
    const { uploadFileFs } = await import("./filesystem");
    return uploadFileFs(bucket, path, body, opts);
  }
  const { uploadFileSupabase } = await import("./supabase");
  return uploadFileSupabase(bucket, path, body, opts);
}

/** Download a blob. Returns null when missing. */
export async function downloadFile(
  bucket: string,
  path: string
): Promise<Buffer | null> {
  if (STORAGE_BACKEND === "filesystem") {
    const { downloadFileFs } = await import("./filesystem");
    return downloadFileFs(bucket, path);
  }
  const { downloadFileSupabase } = await import("./supabase");
  return downloadFileSupabase(bucket, path);
}

/**
 * Generate a time-limited URL the browser can fetch directly. Returns
 * null when the object doesn't exist (Supabase) or when signing fails.
 *
 * The URL shape differs per backend:
 *   * Supabase  → https://<project>.supabase.co/storage/v1/object/sign/...
 *   * Filesystem → /api/storage/<bucket>/<path>?exp=<unix>&sig=<hmac>
 *
 * Both forms are equally usable from the client (e.g. <img src> or
 * window.location for download).
 */
export async function getSignedUrl(
  bucket: string,
  path: string,
  ttlSeconds: number
): Promise<string | null> {
  if (STORAGE_BACKEND === "filesystem") {
    const { getSignedUrlFs } = await import("./filesystem");
    return getSignedUrlFs(bucket, path, ttlSeconds);
  }
  const { getSignedUrlSupabase } = await import("./supabase");
  return getSignedUrlSupabase(bucket, path, ttlSeconds);
}

export async function deleteFile(
  bucket: string,
  path: string
): Promise<void> {
  if (STORAGE_BACKEND === "filesystem") {
    const { deleteFileFs } = await import("./filesystem");
    return deleteFileFs(bucket, path);
  }
  const { deleteFileSupabase } = await import("./supabase");
  return deleteFileSupabase(bucket, path);
}
