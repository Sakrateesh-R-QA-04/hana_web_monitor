/**
 * Workload runner for scheduled jobs.
 *
 * Keep separate from `services/scheduler.ts` (the data-access barrel)
 * — this file orchestrates the actual work (running an SEO audit per
 * website) and would force the data-access barrel to drag in heavy
 * deps like Playwright if we put it inside.
 *
 * Currently dispatches:
 *   - 'seo'   →  for each active website, runs an SEO audit and waits
 *                for it to finish. Sequential, not parallel — each
 *                audit fetches dozens of pages and we don't want to
 *                hammer the target sites or saturate our pool.
 */
import type { ScheduledJobName } from "@/services/scheduler";

export interface JobRunResult {
  status: "ok" | "partial" | "failed";
  summary: string;
}

/**
 * Dispatch a job by name. Caller is responsible for stamping
 * scheduled_jobs.last_run_at via markJobRun afterwards.
 */
export async function runScheduledJob(
  jobName: ScheduledJobName
): Promise<JobRunResult> {
  switch (jobName) {
    case "seo":
      return runSeoForAllSites();
    case "sitemap":
      return runSitemapForAllSites();
    default:
      return {
        status: "failed",
        summary: `Unknown job '${jobName satisfies never}'`,
      };
  }
}

/**
 * Trigger a sitemap sync across every active website. Reuses the
 * existing daemon-time helper (services/sitemapSync::runSitemapSyncTick)
 * but **bypasses the per-site `sitemap_sync_interval_hours` gate** so
 * "Every 5 minutes" actually fires every 5 minutes regardless of the
 * column value. The scheduler IS the cadence source now.
 *
 * Returns a summary like "5 updated · 2 unchanged · 1 error of 8 sites".
 */
async function runSitemapForAllSites(): Promise<JobRunResult> {
  const t0 = Date.now();
  const { runSitemapSyncForAllSites } = await import(
    "@/services/sitemapSync"
  );
  try {
    const { scanned, results } = await runSitemapSyncForAllSites();
    if (scanned === 0) {
      return { status: "ok", summary: "No active websites to sync." };
    }
    const ok = results.filter((r) => r.status === "ok").length;
    const unchanged = results.filter((r) => r.status === "unchanged").length;
    const errored = results.filter((r) => r.status === "error").length;
    const elapsed = formatElapsed(Date.now() - t0);
    const summary = `${ok} updated · ${unchanged} unchanged · ${errored} error${
      errored === 1 ? "" : "s"
    } of ${scanned} sites in ${elapsed}`;
    const status: JobRunResult["status"] =
      errored === 0 ? "ok" : ok + unchanged === 0 ? "failed" : "partial";
    return { status, summary };
  } catch (e) {
    return {
      status: "failed",
      summary: (e as Error).message?.slice(0, 200) ?? "sitemap sync crashed",
    };
  }
}

// Per-dispatch caps and pacing for the SEO scheduler. Defaults are
// chosen to keep the uptime monitor's connection pool usable while
// SEO is grinding through its sweep — see /dashboard/scheduler if
// you want to change the dispatch cadence itself.
//
//   SEO_AUDITS_PER_TICK         — max audits to run per scheduler call.
//                                 With a 60-min cadence and the default
//                                 of 20, 368 sites are covered over
//                                 ~18 hours (well under the once-a-day
//                                 staleness threshold below).
//   SEO_INTER_AUDIT_DELAY_MS    — sleep between audits inside one tick.
//                                 Gives the monitor sweep a predictable
//                                 quiet window between bulk seo_issues
//                                 inserts.
//   SEO_STALE_THRESHOLD_HOURS   — minimum age (since last 'done' audit)
//                                 before a site re-enters the queue.
//                                 Sites audited more recently are
//                                 skipped this tick.
const SEO_AUDITS_PER_TICK = Math.max(
  1,
  Number(process.env.SEO_AUDITS_PER_TICK) || 20
);
const SEO_INTER_AUDIT_DELAY_MS = Math.max(
  0,
  Number(process.env.SEO_INTER_AUDIT_DELAY_MS) || 3_000
);
const SEO_STALE_THRESHOLD_HOURS = Math.max(
  1,
  Number(process.env.SEO_STALE_THRESHOLD_HOURS) || 23
);

/**
 * Audit the stalest N active websites per dispatch.
 *
 * Instead of grinding through all 368 sites in one ~3.6-hour run (which
 * starved the uptime monitor's writes), we now:
 *
 *   1. Order sites by the most-recent 'done' audit ASC, NULLs first —
 *      i.e., never-audited and longest-stale sites surface first.
 *   2. Skip sites already audited within SEO_STALE_THRESHOLD_HOURS so
 *      a tick that runs more often than the staleness threshold is a
 *      cheap no-op.
 *   3. Process at most SEO_AUDITS_PER_TICK audits, sleeping
 *      SEO_INTER_AUDIT_DELAY_MS between each. This spreads the bulk
 *      seo_issues inserts across multiple ticks instead of stacking
 *      them back-to-back.
 *
 * Important: the cron daemon runs OUTSIDE any HTTP request, so we
 * cannot call user-scoped helpers like `services/websites::listWebsites`
 * (those go through `requireAuthUser` → NextAuth's `headers()`, which
 * throws "called outside a request scope" here). Instead we query
 * Kysely directly — same pattern as services/monitor.mssql.ts and
 * services/sitemapSync.mssql.ts.
 *
 * Returns a summary like "5 ok / 1 failed of 20 sites this tick (348
 * remaining stale) in 4m 23s".
 */
async function runSeoForAllSites(): Promise<JobRunResult> {
  const t0 = Date.now();
  const { db } = await import("@/db");
  const { sql } = await import("kysely");
  const { runSeoAudit } = await import("@/services/seo");
  const { parseJson } = await import("@/db/json");

  // Staleness-ordered candidates. OUTER APPLY pulls each site's most
  // recent 'done' audit; the WHERE filter keeps only sites with no
  // recent audit. ORDER BY puts NULL (never audited) at the top by
  // virtue of MSSQL's default ASC NULL ordering.
  type Candidate = {
    id: string;
    name: string;
    last_audit_at: Date | string | null;
  };
  const stalenessCutoffIso = new Date(
    Date.now() - SEO_STALE_THRESHOLD_HOURS * 3_600_000
  ).toISOString();

  const candidatesRes = await sql<Candidate>`
    SELECT TOP (${SEO_AUDITS_PER_TICK + 1})
      w.id, w.name, la.finished_at AS last_audit_at
    FROM dbo.hwm_websites w
    OUTER APPLY (
      SELECT TOP 1 a.finished_at
      FROM dbo.hwm_seo_audits a WITH (READUNCOMMITTED)
      WHERE a.website_id = w.id AND a.status = 'done'
      ORDER BY a.finished_at DESC
    ) la
    WHERE w.is_active = 1
      AND (la.finished_at IS NULL OR la.finished_at < ${stalenessCutoffIso})
    ORDER BY la.finished_at ASC
  `.execute(db);

  const stale = candidatesRes.rows;
  if (stale.length === 0) {
    return {
      status: "ok",
      summary: `No stale audits — all active sites audited within ${SEO_STALE_THRESHOLD_HOURS}h.`,
    };
  }

  // The +1 from TOP lets us cheaply know whether there's more work
  // beyond this tick without a second COUNT(*).
  const remainingAfter = Math.max(0, stale.length - SEO_AUDITS_PER_TICK);
  const batch = stale.slice(0, SEO_AUDITS_PER_TICK);

  let ok = 0;
  let failed = 0;
  let skipped = 0;
  for (let idx = 0; idx < batch.length; idx++) {
    const s = batch[idx];

    // Inter-audit delay — first iteration runs immediately, subsequent
    // ones wait. Lets pending monitor writes drain between audits.
    if (idx > 0 && SEO_INTER_AUDIT_DELAY_MS > 0) {
      await new Promise((r) => setTimeout(r, SEO_INTER_AUDIT_DELAY_MS));
    }

    try {
      // Fetch the full website row + active routes just-in-time so a
      // long batch doesn't act on stale data (someone might have
      // edited the row between the staleness scan and this iteration).
      const raw = await db
        .selectFrom("hwm_websites")
        .selectAll()
        .where("id", "=", s.id)
        .executeTakeFirst();
      if (!raw || !raw.is_active) {
        skipped++;
        continue;
      }

      const routes = await db
        .selectFrom("hwm_routes")
        .selectAll()
        .where("website_id", "=", s.id)
        .where("is_active", "=", true)
        .execute();

      if (routes.length === 0) {
        console.log(`[scheduler:seo] skipping ${raw.name} — 0 routes`);
        skipped++;
        continue;
      }

      // redirect_map is nvarchar(max) JSON in MSSQL — same hydration
      // the service barrel normally does.
      const site = {
        ...raw,
        redirect_map: parseJson(raw.redirect_map, []),
      } as unknown as Parameters<typeof runSeoAudit>[0];

      const auditId = await runSeoAudit(
        site,
        routes as unknown as Parameters<typeof runSeoAudit>[1],
        { environment: "live" }
      );
      console.log(
        `[scheduler:seo] ${raw.name} — audit ${String(auditId).slice(0, 8)}…`
      );
      ok++;
    } catch (e) {
      failed++;
      console.error(`[scheduler:seo] ${s.name} failed`, e);
    }
  }

  const elapsedMs = Date.now() - t0;
  const summary =
    `${ok} ok / ${failed} failed${skipped > 0 ? ` / ${skipped} skipped` : ""}` +
    ` of ${batch.length} this tick` +
    (remainingAfter > 0 ? ` (${remainingAfter} more stale)` : "") +
    ` in ${formatElapsed(elapsedMs)}`;
  const status: JobRunResult["status"] =
    failed === 0 ? "ok" : ok === 0 ? "failed" : "partial";
  return { status, summary };
}

function formatElapsed(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}m ${rem}s`;
}
