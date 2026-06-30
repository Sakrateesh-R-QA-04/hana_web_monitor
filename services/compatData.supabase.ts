/**
 * Supabase impl of compat-build data-access helpers.
 *
 * Extracted so `services/compatRunner.ts` (the Playwright orchestration)
 * stays backend-agnostic. Storage operations (PNG uploads + signed URLs)
 * remain on `sb` directly until Phase 3 replaces Supabase Storage.
 */
import { createClient } from "@/lib/supabase/server";
import { pgError } from "@/lib/utils";
import type { CompatBuild, CompatScreenshot } from "@/types/database";

/**
 * Pop the oldest queued build atomically. Returns null when the queue
 * is empty. The pattern is "find candidate → flip status filtered by
 * id+status=queued" so two workers running in parallel can never both
 * grab the same row.
 */
export async function claimNextQueuedBuild(): Promise<CompatBuild | null> {
  const sb = await createClient();
  const { data: candidate } = await sb
    .from("compat_builds")
    .select("id")
    .eq("status", "queued")
    .order("started_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!candidate) return null;

  const { data, error } = await sb
    .from("compat_builds")
    .update({ status: "running" })
    .eq("id", candidate.id)
    .eq("status", "queued")
    .select("*")
    .maybeSingle();
  if (error || !data) return null;
  return data as CompatBuild;
}

export async function markBuildFailed(
  buildId: string,
  message: string,
  partial: CompatScreenshot[] = []
): Promise<void> {
  const sb = await createClient();
  const { error } = await sb
    .from("compat_builds")
    .update({
      status: "failed",
      error_message: message.slice(0, 2000),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      screenshots: partial as any,
      finished_at: new Date().toISOString(),
    })
    .eq("id", buildId);
  if (error) throw pgError(error, "markBuildFailed");
}

export async function markBuildCompleted(
  buildId: string,
  screenshots: CompatScreenshot[]
): Promise<void> {
  const sb = await createClient();
  const { error } = await sb
    .from("compat_builds")
    .update({
      status: "completed",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      screenshots: screenshots as any,
      finished_at: new Date().toISOString(),
    })
    .eq("id", buildId);
  if (error) throw pgError(error, "markBuildCompleted");
}

export async function updateBuildScreenshots(
  buildId: string,
  screenshots: CompatScreenshot[]
): Promise<void> {
  const sb = await createClient();
  const { error } = await sb
    .from("compat_builds")
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .update({ screenshots: screenshots as any })
    .eq("id", buildId);
  if (error) throw pgError(error, "updateBuildScreenshots");
}

export interface CreateBuildInput {
  websiteId: string;
  userId: string;
  targetUrl: string;
  browsers: import("@/types/database").CompatBrowserSpec[];
}

/**
 * Insert a new queued build. Returns the newly-created row's id +
 * status — that's all the POST endpoint needs to echo back.
 */
export async function createBuild(
  input: CreateBuildInput
): Promise<{ id: string; status: string }> {
  const sb = await createClient();
  const { data, error } = await sb
    .from("compat_builds")
    .insert({
      website_id: input.websiteId,
      user_id: input.userId,
      target_url: input.targetUrl,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      browsers: input.browsers as any,
      status: "queued",
    })
    .select("id, status")
    .single();
  if (error) throw pgError(error, "createBuild");
  return data as { id: string; status: string };
}

/**
 * Recent compat builds for a single website, newest first. Capped at
 * `limit` (default 20) — enough for the UI history picker.
 */
export async function listRecentBuilds(
  websiteId: string,
  limit = 20
): Promise<CompatBuild[]> {
  const sb = await createClient();
  const { data, error } = await sb
    .from("compat_builds")
    .select("*")
    .eq("website_id", websiteId)
    .order("started_at", { ascending: false })
    .limit(limit);
  if (error) throw pgError(error, "listRecentBuilds");
  return (data ?? []) as CompatBuild[];
}

/**
 * Single build by (websiteId, buildId). Returns null when the build
 * doesn't exist or doesn't belong to the website (cross-site IDs).
 */
export async function getBuildById(
  websiteId: string,
  buildId: string
): Promise<CompatBuild | null> {
  const sb = await createClient();
  const { data, error } = await sb
    .from("compat_builds")
    .select("*")
    .eq("id", buildId)
    .eq("website_id", websiteId)
    .maybeSingle();
  if (error) throw pgError(error, "getBuildById");
  return (data ?? null) as CompatBuild | null;
}

/** Sweep any rows stuck in `running` for more than 10 minutes. */
export async function reapStaleBuilds(): Promise<void> {
  const sb = await createClient();
  const cutoff = new Date(Date.now() - 10 * 60_000).toISOString();
  const { error } = await sb
    .from("compat_builds")
    .update({
      status: "failed",
      error_message: "Worker crashed or restarted mid-build",
      finished_at: new Date().toISOString(),
    })
    .eq("status", "running")
    .lt("started_at", cutoff);
  if (error) throw pgError(error, "reapStaleBuilds");
}
