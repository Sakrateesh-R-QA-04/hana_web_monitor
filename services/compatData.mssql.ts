/**
 * MSSQL impl of compat-build data-access helpers.
 * See compatData.supabase.ts for the docstring/contract.
 */
import { db } from "@/db";
import { stringifyJson, parseJson } from "@/db/json";
import { pgError } from "@/lib/utils";
import type {
  CompatBuild,
  CompatBrowserSpec,
  CompatScreenshot,
} from "@/types/database";

/**
 * Pop the oldest queued build atomically using a conditional UPDATE.
 *
 * MSSQL's OUTPUT INSERTED.* with a WHERE filter is a single round-trip
 * compare-and-swap: the row only flips when status is still `queued`,
 * so two concurrent workers can never both grab the same row.
 */
export async function claimNextQueuedBuild(): Promise<CompatBuild | null> {
  try {
    // Step 1 — find the oldest queued candidate.
    const candidate = await db
      .selectFrom("hwm_compat_builds")
      .select(["id"])
      .where("status", "=", "queued")
      .orderBy("started_at", "asc")
      .offset(0)
      .fetch(1)
      .executeTakeFirst();
    if (!candidate) return null;

    // Step 2 — atomic claim (UPDATE filtered by id+status, OUTPUT
    // returns the row if we won the race).
    const claimed = await db
      .updateTable("hwm_compat_builds")
      .set({ status: "running" })
      .where("id", "=", candidate.id)
      .where("status", "=", "queued")
      .output([
        "inserted.id",
        "inserted.website_id",
        "inserted.user_id",
        "inserted.target_url",
        "inserted.status",
        "inserted.browsers",
        "inserted.screenshots",
        "inserted.error_message",
        "inserted.started_at",
        "inserted.finished_at",
      ])
      .executeTakeFirst();
    if (!claimed) return null;

    // browsers / screenshots are nvarchar(max) JSON — parse for callers.
    return {
      ...claimed,
      browsers:
        (parseJson<CompatBrowserSpec[]>(claimed.browsers, []) ?? []) as CompatBrowserSpec[],
      screenshots:
        (parseJson<CompatScreenshot[]>(claimed.screenshots, []) ?? []) as CompatScreenshot[],
    } as CompatBuild;
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "claimNextQueuedBuild"
    );
  }
}

export async function markBuildFailed(
  buildId: string,
  message: string,
  partial: CompatScreenshot[] = []
): Promise<void> {
  try {
    await db
      .updateTable("hwm_compat_builds")
      .set({
        status: "failed",
        error_message: message.slice(0, 2000),
        screenshots: stringifyJson(partial) as unknown as string,
        finished_at: new Date(),
      })
      .where("id", "=", buildId)
      .execute();
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "markBuildFailed"
    );
  }
}

export async function markBuildCompleted(
  buildId: string,
  screenshots: CompatScreenshot[]
): Promise<void> {
  try {
    await db
      .updateTable("hwm_compat_builds")
      .set({
        status: "completed",
        screenshots: stringifyJson(screenshots) as unknown as string,
        finished_at: new Date(),
      })
      .where("id", "=", buildId)
      .execute();
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "markBuildCompleted"
    );
  }
}

export async function updateBuildScreenshots(
  buildId: string,
  screenshots: CompatScreenshot[]
): Promise<void> {
  try {
    await db
      .updateTable("hwm_compat_builds")
      .set({ screenshots: stringifyJson(screenshots) as unknown as string })
      .where("id", "=", buildId)
      .execute();
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "updateBuildScreenshots"
    );
  }
}

export interface CreateBuildInput {
  websiteId: string;
  userId: string;
  targetUrl: string;
  browsers: CompatBrowserSpec[];
}

/**
 * Insert a new queued build via INSERT ... OUTPUT INSERTED so we can
 * return the auto-generated id immediately.
 */
export async function createBuild(
  input: CreateBuildInput
): Promise<{ id: string; status: string }> {
  try {
    const row = await db
      .insertInto("hwm_compat_builds")
      .values({
        website_id: input.websiteId,
        user_id: input.userId,
        target_url: input.targetUrl,
        browsers: stringifyJson(input.browsers) as unknown as string,
        // Empty array → tedious's mssql JSON column wants a string, not null
        screenshots: stringifyJson([]) as unknown as string,
        status: "queued",
      })
      .output(["inserted.id", "inserted.status"])
      .executeTakeFirstOrThrow();
    return { id: row.id, status: row.status };
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "createBuild"
    );
  }
}

function hydrateBuild(row: {
  browsers: unknown;
  screenshots: unknown;
}): CompatBuild {
  return {
    ...(row as unknown as CompatBuild),
    browsers:
      (parseJson<CompatBrowserSpec[]>(row.browsers, []) ?? []) as CompatBrowserSpec[],
    screenshots:
      (parseJson<CompatScreenshot[]>(row.screenshots, []) ?? []) as CompatScreenshot[],
  } as CompatBuild;
}

/**
 * Recent compat builds for a single website. Kysely 0.27.6 emits bad
 * SQL for `.limit()` on MSSQL, so we use `.offset(0).fetch(N)` plus
 * the mandatory ORDER BY.
 */
export async function listRecentBuilds(
  websiteId: string,
  limit = 20
): Promise<CompatBuild[]> {
  try {
    const rows = await db
      .selectFrom("hwm_compat_builds")
      .selectAll()
      .where("website_id", "=", websiteId)
      .orderBy("started_at", "desc")
      .offset(0)
      .fetch(limit)
      .execute();
    return rows.map((r) => hydrateBuild(r));
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "listRecentBuilds"
    );
  }
}

export async function getBuildById(
  websiteId: string,
  buildId: string
): Promise<CompatBuild | null> {
  try {
    const row = await db
      .selectFrom("hwm_compat_builds")
      .selectAll()
      .where("id", "=", buildId)
      .where("website_id", "=", websiteId)
      .executeTakeFirst();
    return row ? hydrateBuild(row) : null;
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "getBuildById"
    );
  }
}

export async function reapStaleBuilds(): Promise<void> {
  try {
    const cutoff = new Date(Date.now() - 10 * 60_000).toISOString();
    await db
      .updateTable("hwm_compat_builds")
      .set({
        status: "failed",
        error_message: "Worker crashed or restarted mid-build",
        finished_at: new Date(),
      })
      .where("status", "=", "running")
      .where("started_at", "<", cutoff)
      .execute();
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "reapStaleBuilds"
    );
  }
}
