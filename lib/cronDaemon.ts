/**
 * In-process background daemon — started from `instrumentation.ts` when the
 * Next.js server boots. Owns three periodic tasks:
 *
 *   1. **Uptime monitor sweep** — every 60s, checks every due route.
 *   2. **Nightly cleanup**       — every hour, runs when it's 03:00 UTC.
 *   3. **Compat build worker**   — every 30s, claims queued compat builds
 *      and runs Playwright against them.
 *
 * All three run inside the same Node process that serves HTTP requests —
 * no separate worker needed. For deployments where the Next.js server can't
 * hold long-running work (Vercel serverless, etc.) set
 * `DISABLE_INTERNAL_CRON=1` and drive the HTTP endpoints with external cron
 * instead (Vercel Cron, GitHub Actions, cron-job.org).
 *
 * Idempotency: the module-scoped `started` flag ensures we only register
 * intervals once per Node process, even if `startDaemon()` is called more
 * than once (can happen with Next.js dev HMR edge cases).
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { USE_MSSQL } from "@/lib/backend";

// Use globalThis (instead of a module-scoped variable) so the flag
// SURVIVES HMR module reloads in `next dev`. Without this, every code
// edit that touches a transitively-imported module reloads cronDaemon.ts,
// resets `started` to false, and re-registers all the setIntervals —
// while the previous timers stay alive. After a few edits you have N
// concurrent daemons all polling the same DB row.
//
// The atomic claim in services/longDownNotifier.ts prevents duplicate
// Slack messages even when this happens, but stacked daemons still waste
// DB queries and clutter logs. This guard fixes the root cause.
const G = globalThis as unknown as {
  __hanaDaemonStarted?: boolean;
};

export function startDaemon(): void {
  if (G.__hanaDaemonStarted) {
    console.log("[daemon] already started in this process — skipping");
    return;
  }
  if (process.env.DISABLE_INTERNAL_CRON === "1") {
    console.log("[daemon] disabled via DISABLE_INTERNAL_CRON=1");
    return;
  }

  // Supabase service-role client is only required when at least one
  // service still routes through the Supabase impl. Under USE_MSSQL=1
  // the data-access barrels resolve to the MSSQL impls which ignore
  // the `sb` argument, so we let the daemon boot without Supabase
  // env vars in that mode.
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  let sb: SupabaseClient<Database>;
  if (url && serviceKey) {
    sb = createClient<Database>(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  } else if (USE_MSSQL) {
    // The MSSQL service impls don't touch this object — but the
    // function signatures still expect a SupabaseClient. We hand them
    // a typed null cast to keep the call sites happy without bringing
    // up an HTTP client.
    console.log(
      "[daemon] running without Supabase client (USE_MSSQL=1); MSSQL impls ignore the sb param"
    );
    sb = null as unknown as SupabaseClient<Database>;
  } else {
    console.warn(
      "[daemon] disabled — NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY required (or set USE_MSSQL=1)"
    );
    return;
  }

  G.__hanaDaemonStarted = true;

  console.log(
    "[daemon] starting — uptime monitor (60s), compat worker (30s), Slack long-down notifier (60s), sitemap auto-sync (15min), scheduler (5min), uptime-stats cache refresh (5min, MSSQL only). Log/alert cleanup runs hourly via Windows Task Scheduler (MSSQL) or pg_cron (Postgres)."
  );

  // ─── Uptime monitor ────────────────────────────────────────────────────
  // Lazy-import to avoid loading the monitor (and its deps) during build.
  let monitorInFlight: Promise<unknown> | null = null;
  async function monitorTick() {
    if (monitorInFlight) return;
    try {
      const { runMonitoringSweep } = await import("@/services/monitor");
      const started = Date.now();
      monitorInFlight = runMonitoringSweep(sb)
        .then((result) => {
          console.log(
            `[daemon:monitor] swept ${result.checked} routes in ${Date.now() - started}ms`
          );
        })
        .catch((e) => console.error("[daemon:monitor] sweep crashed", e))
        .finally(() => {
          monitorInFlight = null;
        });
    } catch (e) {
      console.error("[daemon:monitor] failed to start sweep", e);
    }
  }

  // ─── Compat worker ─────────────────────────────────────────────────────
  let compatRunning = false;
  async function compatTick() {
    if (compatRunning) return;
    compatRunning = true;
    try {
      const { processOneBuild, reapStaleBuilds } = await import(
        "@/services/compatRunner"
      );
      await reapStaleBuilds(sb);
      const didWork = await processOneBuild(sb);
      if (didWork) {
        // Fire another tick soon so a backlog drains without waiting 30s
        // between each build.
        setTimeout(() => {
          compatTick().catch((e) =>
            console.error("[daemon:compat] tick crashed", e)
          );
        }, 500);
      }
    } catch (e) {
      console.error("[daemon:compat] tick crashed", e);
    } finally {
      compatRunning = false;
    }
  }

  // ─── Slack long-down notifier ─────────────────────────────────────────
  // Runs once a minute. Finds DOWN alerts that have been open for ≥30
  // minutes and forwards them to Slack (per-site override beats the
  // global SLACK_WEBHOOK_URL env var). Each alert is marked as notified
  // so we never double-send.
  let slackTickInFlight = false;
  async function slackTick() {
    if (slackTickInFlight) return;
    slackTickInFlight = true;
    try {
      const { notifyLongDownAlerts } = await import(
        "@/services/longDownNotifier"
      );
      await notifyLongDownAlerts();
    } catch (e) {
      console.error("[daemon:slack] tick crashed", e);
    } finally {
      slackTickInFlight = false;
    }
  }

  // ─── Sitemap auto-sync (per-site fallback) ────────────────────────────
  // Layered design — global scheduler is the primary path:
  //   * If `dbo.hwm_scheduled_jobs.sitemap.enabled = 1`, the scheduler tick
  //     (below) drives sitemap sync across every active website at the
  //     global cadence. This per-site tick is SUPPRESSED so the two
  //     paths can't double-write the same rows.
  //   * If `enabled = 0`, sitemap sync falls back to this per-site path,
  //     which honours each website's `sitemap_auto_sync` flag and
  //     `sitemap_sync_interval_hours` cadence.
  //
  // The conditional GET (If-None-Match / If-Modified-Since) means an
  // unchanged sitemap costs ~one HEAD-style request and zero DB writes.
  let sitemapTickInFlight = false;
  async function sitemapTick() {
    if (sitemapTickInFlight) return;
    sitemapTickInFlight = true;
    try {
      // Global wins — skip the per-site tick when the scheduler job is
      // active. Tiny query (single-row PK lookup) so safe to do per tick.
      if (USE_MSSQL) {
        try {
          const { db } = await import("@/db");
          const row = await db
            .selectFrom("hwm_scheduled_jobs")
            .select(["enabled"])
            .where("job_name", "=", "sitemap")
            .executeTakeFirst();
          if (row?.enabled) {
            // Global path owns sitemap sync — nothing to do here.
            return;
          }
        } catch (e) {
          // If the check fails, fall through to the per-site path
          // rather than silently skipping forever. Worst case is one
          // double-sync, not a missed sync.
          console.warn(
            "[daemon:sitemap] could not check global job state; falling back to per-site path",
            e
          );
        }
      }
      const { runSitemapSyncTick } = await import("@/services/sitemapSync");
      const t0 = Date.now();
      const { scanned, results } = await runSitemapSyncTick(sb);
      if (scanned > 0) {
        const ok = results.filter((r) => r.status === "ok").length;
        const unchanged = results.filter((r) => r.status === "unchanged").length;
        const errored = results.filter((r) => r.status === "error").length;
        console.log(
          `[daemon:sitemap] synced ${scanned} websites in ${Date.now() - t0}ms — ${ok} updated, ${unchanged} unchanged, ${errored} errored`
        );
      }
    } catch (e) {
      console.error("[daemon:sitemap] tick crashed", e);
    } finally {
      sitemapTickInFlight = false;
    }
  }

  // ─── Scheduler tick ────────────────────────────────────────────────
  // Every 5 minutes, check dbo.hwm_scheduled_jobs for any rows whose
  // next_run_at <= now and dispatch them. Currently the only job is
  // 'seo' — runs an SEO audit for every active website on the
  // configured cadence (1/3/5/7/14/30 days, set via /dashboard/scheduler).
  //
  // Only useful under USE_MSSQL=1 — under Supabase the data-access
  // helpers are no-ops so the tick costs nothing but a function call.
  let schedulerTickInFlight = false;
  async function schedulerTick() {
    if (schedulerTickInFlight) return;
    schedulerTickInFlight = true;
    try {
      const { listDueJobs, markJobRun } = await import(
        "@/services/scheduler"
      );
      const due = await listDueJobs();
      if (due.length === 0) return;
      const { runScheduledJob } = await import("@/services/schedulerRunner");
      for (const job of due) {
        const t0 = Date.now();
        console.log(`[daemon:scheduler] dispatching '${job.job_name}'`);
        try {
          const result = await runScheduledJob(job.job_name);
          await markJobRun({
            jobName: job.job_name,
            status: result.status,
            summary: result.summary,
          });
          console.log(
            `[daemon:scheduler] '${job.job_name}' ${result.status} in ${Date.now() - t0}ms — ${result.summary}`
          );
        } catch (e) {
          await markJobRun({
            jobName: job.job_name,
            status: "failed",
            summary: (e as Error).message?.slice(0, 200) ?? "Unknown error",
          });
          console.error(`[daemon:scheduler] '${job.job_name}' crashed`, e);
        }
      }
    } catch (e) {
      console.error("[daemon:scheduler] tick crashed", e);
    } finally {
      schedulerTickInFlight = false;
    }
  }

  // ─── Uptime-stats cache refresh ────────────────────────────────────
  // Repopulates dbo.hwm_website_uptime_stats_cache by calling
  // dbo.hwm_refresh_website_uptime_stats. The dashboard reads from that
  // cache; without a refresh the numbers go stale. MSSQL-only — under
  // Supabase the dashboard reads the live VIEW, no cache to refresh.
  let statsTickInFlight = false;
  async function statsTick() {
    if (!USE_MSSQL) return;
    if (statsTickInFlight) return;
    statsTickInFlight = true;
    try {
      const { sql } = await import("kysely");
      const { db } = await import("@/db");
      const t0 = Date.now();
      await sql`EXEC dbo.hwm_refresh_website_uptime_stats`.execute(db);
      console.log(
        `[daemon:stats] refreshed website_uptime_stats_cache in ${Date.now() - t0}ms`
      );
    } catch (e) {
      console.error("[daemon:stats] refresh crashed", e);
    } finally {
      statsTickInFlight = false;
    }
  }

  // ─── Cleanup is delegated to pg_cron now ───────────────────────────
  // Migration 022 schedules `run_monitoring_cleanup()` to run hourly
  // inside Postgres directly (independent of whether the dev server is
  // up). It applies free-tier-friendly retention:
  //   * UP logs: 24h
  //   * DOWN logs: 7d
  //   * RECOVERED alerts: 24h
  //   * DOWN alerts: 90d
  //
  // The previous daemon-driven cleanup was unreliable because it only
  // ran during the 03:00 UTC hour while the dev server happened to be
  // up — many dev sessions skipped weeks of cleanups, letting the table
  // bloat to GBs. pg_cron fixes that.
  //
  // No cleanup function lives here anymore — keeping it would race
  // pg_cron and produce confusing duplicate-delete logs.

  // Kick off first ticks after short delays so they don't compete with
  // server startup.
  setTimeout(() => {
    monitorTick().catch((e) => console.error("[daemon:monitor]", e));
  }, 3_000);
  setTimeout(() => {
    compatTick().catch((e) => console.error("[daemon:compat]", e));
  }, 5_000);
  setTimeout(() => {
    slackTick().catch((e) => console.error("[daemon:slack]", e));
  }, 7_000);
  // First sitemap tick fires 30s after boot so we don't race the auth
  // table prewarm or the first monitor sweep.
  setTimeout(() => {
    sitemapTick().catch((e) => console.error("[daemon:sitemap]", e));
  }, 30_000);
  // First scheduler tick a bit later — gives the rest of the system
  // time to settle before we potentially start an N-site SEO sweep.
  setTimeout(() => {
    schedulerTick().catch((e) => console.error("[daemon:scheduler]", e));
  }, 60_000);
  // First stats refresh fires shortly after boot so the dashboard has
  // fresh numbers the moment the server is up. Subsequent refreshes
  // happen on the 2-min setInterval below.
  setTimeout(() => {
    statsTick().catch((e) => console.error("[daemon:stats]", e));
  }, 10_000);

  setInterval(() => {
    monitorTick().catch((e) => console.error("[daemon:monitor]", e));
  }, 60_000);
  setInterval(() => {
    compatTick().catch((e) => console.error("[daemon:compat]", e));
  }, 30_000);
  setInterval(() => {
    slackTick().catch((e) => console.error("[daemon:slack]", e));
  }, 60_000);
  setInterval(() => {
    sitemapTick().catch((e) => console.error("[daemon:sitemap]", e));
  }, 15 * 60_000); // 15-min poll; per-site interval gates actual work
  setInterval(() => {
    schedulerTick().catch((e) => console.error("[daemon:scheduler]", e));
  }, 5 * 60_000); // 5-min poll; per-job next_run_at gates actual work
  setInterval(() => {
    statsTick().catch((e) => console.error("[daemon:stats]", e));
  }, 5 * 60_000); // 5-min refresh — the proc scans 24h of logs and reads
                  // routes/websites; running it more often than that
                  // started competing with monitor sweep writes.
  // Note: log/alert cleanup used to run on a setInterval here too;
  // it's been moved to pg_cron (migration 022) so it works independently
  // of the Next.js dev server's uptime. See the comment block above.
}
