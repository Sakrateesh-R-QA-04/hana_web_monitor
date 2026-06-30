/**
 * Supabase Storage backend for the storage abstraction.
 *
 * Wraps the existing `sb.storage.from(bucket).*` calls so the rest of
 * the codebase doesn't need to know we're on Supabase. Phase 4 cleanup
 * deletes this file when we drop the Supabase dependency entirely.
 */
import { createServiceClient } from "@/lib/supabase/server";
import type { UploadOpts } from "./index";

/**
 * Get a service-role Supabase client. We use service role for storage
 * because:
 *   1. The cron daemon and some API routes run without a user session
 *   2. Storage access is gated by signed URLs we generate, not RLS
 *   3. RLS on storage.objects is a footgun — easy to lock out the
 *      daemon while trying to lock out users
 */
function getClient() {
  return createServiceClient();
}

export async function uploadFileSupabase(
  bucket: string,
  path: string,
  body: Buffer | Uint8Array,
  opts: UploadOpts = {}
): Promise<void> {
  const sb = getClient();
  const { error } = await sb.storage.from(bucket).upload(path, body, {
    contentType: opts.contentType ?? "application/octet-stream",
    upsert: opts.upsert ?? false,
  });
  if (error) throw new Error(`Storage upload failed: ${error.message}`);
}

export async function downloadFileSupabase(
  bucket: string,
  path: string
): Promise<Buffer | null> {
  const sb = getClient();
  const { data, error } = await sb.storage.from(bucket).download(path);
  if (error) {
    // 404-style errors come through as "Object not found"; treat as null.
    if (/not found/i.test(error.message)) return null;
    throw new Error(`Storage download failed: ${error.message}`);
  }
  if (!data) return null;
  return Buffer.from(await data.arrayBuffer());
}

export async function getSignedUrlSupabase(
  bucket: string,
  path: string,
  ttlSeconds: number
): Promise<string | null> {
  const sb = getClient();
  const { data, error } = await sb.storage
    .from(bucket)
    .createSignedUrl(path, ttlSeconds);
  if (error) {
    if (/not found/i.test(error.message)) return null;
    throw new Error(`Signed URL failed: ${error.message}`);
  }
  return data?.signedUrl ?? null;
}

export async function deleteFileSupabase(
  bucket: string,
  path: string
): Promise<void> {
  const sb = getClient();
  const { error } = await sb.storage.from(bucket).remove([path]);
  if (error) throw new Error(`Storage delete failed: ${error.message}`);
}
