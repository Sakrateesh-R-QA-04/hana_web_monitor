/**
 * Playwright-backed cross-browser compatibility runner.
 *
 * Consumes queued rows from `compat_builds`, launches Chromium / Firefox /
 * WebKit, captures a screenshot for each requested browser+viewport combo,
 * uploads the PNGs to Supabase Storage, and writes results back to the row.
 *
 * Designed to run inside the local `npm run cron` process — not inside a
 * Next.js serverless function (Playwright's browser binaries are too big).
 *
 * Architecture:
 *   - `processQueuedBuilds(sb)` — single entry point called on every cron tick
 *   - Finds the oldest `queued` build, claims it by setting status='running'
 *   - Launches each requested engine ONCE, reuses the browser for all
 *     viewports on that engine → much faster than a browser-per-screenshot
 *   - On failure (timeout, crash), logs error_message and sets status='failed'
 *   - One build per tick to avoid resource contention on a dev machine
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  CompatBuild,
  CompatBrowserSpec,
  CompatScreenshot,
  Database,
} from "@/types/database";
// Backend-aware data access for `compat_builds`. Storage operations
// (PNG uploads) still go through the Supabase client `sb` for now —
// Phase 3 will replace Storage too.
import {
  claimNextQueuedBuild,
  markBuildFailed as _markBuildFailed,
  markBuildCompleted as _markBuildCompleted,
  updateBuildScreenshots as _updateBuildScreenshots,
  reapStaleBuilds as _reapStaleBuilds,
} from "@/services/compatData";

type Sb = SupabaseClient<Database>;

const BUCKET = "compat-screenshots";
const BROWSER_LAUNCH_TIMEOUT_MS = 60_000; // `browser.launch()` hard cap
const PAGE_NAV_TIMEOUT_MS = 45_000; // generous so heavy sites still make it
const PAGE_LOAD_WAIT_MS = 2_500; // grace period for late-rendering content
const PER_SPEC_TIMEOUT_MS = 120_000; // total per-browser cap (launch+nav+shot)
const BUILD_OVERALL_TIMEOUT_MS = 8 * 60_000; // 8 min hard cap per build
const MAX_SCREENSHOT_HEIGHT = 16_000; // stay well under Playwright's 32767 limit

/**
 * Wrap a promise with a timeout. Rejects with a tagged error if the promise
 * doesn't resolve in `ms` — used so a stuck Playwright call doesn't pin the
 * whole worker indefinitely.
 */
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms}ms`));
    }, ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * Lazy-load Playwright so the Next.js build process doesn't need to resolve
 * browser binaries. Only the worker process imports this file.
 */
async function loadPlaywright() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const pw = await import("playwright");
  return pw;
}

/**
 * Playwright ships the version-locked browser build expected at a specific
 * path; if the installed binary version is older than what the runtime
 * expects, every launch() fails with "Executable doesn't exist at …".
 * We recognise that exact error and auto-run `playwright install` once —
 * this makes the system self-heal after a `playwright` package upgrade
 * without the user needing to remember to re-run the install command.
 */
let autoInstallAttempted = false;

function isMissingBrowserError(e: unknown): boolean {
  const msg = String((e as any)?.message ?? e ?? "");
  return (
    msg.includes("Executable doesn't exist") ||
    msg.includes("browserType.launch") ||
    msg.includes("Please run the following command to download new browsers")
  );
}

async function attemptBrowserReinstall(): Promise<boolean> {
  if (autoInstallAttempted) return false;
  autoInstallAttempted = true;
  console.log(
    "[compat] browser binaries missing — running `playwright install` to self-heal…"
  );
  try {
    const { spawn } = await import("node:child_process");
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        process.platform === "win32" ? "npx.cmd" : "npx",
        ["playwright", "install", "chromium", "firefox", "webkit"],
        { stdio: "inherit" }
      );
      child.on("exit", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`playwright install exited with code ${code}`));
      });
      child.on("error", reject);
    });
    console.log("[compat] playwright install completed");
    return true;
  } catch (e) {
    console.error("[compat] automatic playwright install failed", e);
    return false;
  }
}

type EngineKey = "chromium" | "firefox" | "webkit";

function parseViewport(vp: string): { width: number; height: number } {
  const m = vp.match(/^(\d{2,5})x(\d{2,5})$/);
  if (!m) return { width: 1280, height: 800 };
  return { width: Number(m[1]), height: Number(m[2]) };
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
}

// claimNext / markFailed / markCompleted moved to services/compatData
// (backend-aware via USE_MSSQL). The compatRunner just calls those.

async function uploadScreenshot(
  _sb: Sb,
  buildId: string,
  slug: string,
  bytes: Uint8Array
): Promise<string> {
  // Backend-aware via lib/storage — STORAGE_BACKEND env var picks
  // Supabase or filesystem. The `sb` parameter is preserved for
  // signature compat; the new storage layer doesn't need it.
  const { uploadFile } = await import("@/lib/storage");
  const path = `${buildId}/${slug}.png`;
  await uploadFile(BUCKET, path, bytes, {
    contentType: "image/png",
    upsert: true,
  });
  return path;
}

type CaptureResult = {
  slug: string;
  storage_path: string | null;
  duration_ms: number;
  error: string | null;
  console_errors: number;
  console_error_samples: string[];
  network_failures: number;
  network_failure_samples: string[];
  load_time_ms: number | null;
};

const MAX_SAMPLES = 5;

function trim(s: string, max = 200): string {
  return s.length <= max ? s : s.slice(0, max - 1) + "…";
}

/**
 * Run the screenshots for a single engine — takes one browser instance and
 * cycles through every spec that requested this engine.
 *
 * @param onSpecStart  Called just before each spec is attempted. Lets the
 *                     caller update the DB row so the UI can show
 *                     "capturing X right now" to the user.
 * @param onSpecDone   Called after each spec finishes (success OR failure).
 */
async function runEngine(
  sb: Sb,
  buildId: string,
  targetUrl: string,
  engine: EngineKey,
  specs: CompatBrowserSpec[],
  pw: Awaited<ReturnType<typeof loadPlaywright>>,
  onSpecStart: (spec: CompatBrowserSpec) => Promise<void>,
  onSpecDone: (spec: CompatBrowserSpec, result: CaptureResult) => Promise<void>
): Promise<Record<string, CaptureResult>> {
  const results: Record<string, CaptureResult> = {};
  const browserType = pw[engine];
  const devices = pw.devices;

  let browser: import("playwright").Browser | null = null;
  try {
    // Step 1 — launch the browser (hard 60s cap).
    const doLaunch = () =>
      browserType.launch({
        headless: true,
        timeout: BROWSER_LAUNCH_TIMEOUT_MS,
      });
    try {
      browser = await withTimeout(
        doLaunch(),
        BROWSER_LAUNCH_TIMEOUT_MS + 5_000,
        `${engine}.launch()`
      );
    } catch (launchErr) {
      if (isMissingBrowserError(launchErr)) {
        const reinstalled = await attemptBrowserReinstall();
        if (reinstalled) {
          browser = await withTimeout(
            doLaunch(),
            BROWSER_LAUNCH_TIMEOUT_MS + 5_000,
            `${engine}.launch() (after reinstall)`
          );
        } else {
          throw launchErr;
        }
      } else {
        throw launchErr;
      }
    }

    for (const spec of specs) {
      const specKey = `${spec.engine}|${spec.name}|${spec.viewport}|${spec.device ?? ""}`;
      const slug = slugify(
        `${spec.engine}-${spec.device ?? spec.viewport}-${spec.name}`
      );
      const start = Date.now();
      await onSpecStart(spec);
      // Telemetry collected across the lifetime of the page in this spec.
      // Declared OUTSIDE the try so the catch handler can include whatever
      // we observed before the throw.
      const consoleErrors: string[] = [];
      const networkFailures: string[] = [];
      let loadTimeMs: number | null = null;
      try {
        const deviceDescriptor =
          spec.device && devices[spec.device] ? devices[spec.device] : null;
        const contextOptions = deviceDescriptor
          ? { ...deviceDescriptor }
          : { viewport: parseViewport(spec.viewport) };

        // Wrap the whole spec (context+nav+shot+upload) so one slow page
        // can't eat the build's overall budget.
        const captureOnce = async () => {
          const context = await browser!.newContext(contextOptions);
          try {
            const page = await context.newPage();
            page.setDefaultTimeout(PAGE_NAV_TIMEOUT_MS);

            // ─── Compat checklist telemetry ──────────────────────────────
            // JS exceptions thrown by the page (the most reliable "site is
            // broken" signal short of visual inspection).
            page.on("pageerror", (err) => {
              if (consoleErrors.length < 50)
                consoleErrors.push(trim(`PageError: ${err.message}`));
            });
            // console.error() calls.
            page.on("console", (msg) => {
              if (msg.type() !== "error") return;
              if (consoleErrors.length < 50)
                consoleErrors.push(trim(`Console: ${msg.text()}`));
            });
            // 4xx / 5xx HTTP responses — most third-party API failures and
            // broken media files surface here.
            page.on("response", (resp) => {
              const status = resp.status();
              if (status < 400) return;
              if (networkFailures.length < 50)
                networkFailures.push(trim(`${status} ${resp.url()}`));
            });
            // Network errors that never produce a response (DNS fail,
            // refused connection, timeout).
            page.on("requestfailed", (req) => {
              const reason = req.failure()?.errorText ?? "failed";
              if (networkFailures.length < 50)
                networkFailures.push(trim(`${reason} ${req.url()}`));
            });

            // Use `domcontentloaded` — fires as soon as the HTML is parsed
            // and primary scripts have executed. `load` waits for every
            // sub-resource (images, iframes, ads) which many modern sites
            // never fully hit. We follow with an explicit grace period to
            // let late-rendered content settle, then screenshot.
            await page.goto(targetUrl, {
              waitUntil: "domcontentloaded",
              timeout: PAGE_NAV_TIMEOUT_MS,
            });
            // Short grace period for late JS (carousels, font swaps, etc.).
            await page.waitForTimeout(PAGE_LOAD_WAIT_MS);

            // Read load timing from the Performance API. Falls back to null
            // if not available (some sandboxed iframes etc.).
            try {
              loadTimeMs = await page.evaluate(() => {
                const t = performance.timing;
                if (!t || !t.navigationStart || !t.loadEventEnd) return null;
                const v = t.loadEventEnd - t.navigationStart;
                return v > 0 && v < 600_000 ? v : null;
              });
            } catch {
              /* ignore — telemetry is best-effort */
            }

            // Try fullPage first. If the page is so tall that the resulting
            // PNG would exceed Playwright's 32767px dimension cap (common on
            // mobile viewports of long scrolling pages), fall back to a
            // clipped screenshot capped at MAX_SCREENSHOT_HEIGHT.
            try {
              return await page.screenshot({ fullPage: true, type: "png" });
            } catch (shotErr: any) {
              const m = String(shotErr?.message ?? "");
              if (!m.includes("32767") && !m.includes("larger than")) throw shotErr;
              const dims = await page.evaluate(() => ({
                w: Math.max(
                  document.documentElement.scrollWidth,
                  document.documentElement.clientWidth
                ),
                h: Math.max(
                  document.documentElement.scrollHeight,
                  document.documentElement.clientHeight
                ),
              }));
              return await page.screenshot({
                type: "png",
                clip: {
                  x: 0,
                  y: 0,
                  width: Math.min(dims.w, MAX_SCREENSHOT_HEIGHT),
                  height: Math.min(dims.h, MAX_SCREENSHOT_HEIGHT),
                },
              });
            }
          } finally {
            await context.close().catch(() => {});
          }
        };

        const png = await withTimeout(
          captureOnce(),
          PER_SPEC_TIMEOUT_MS,
          `${spec.name} capture`
        );
        const storagePath = await uploadScreenshot(sb, buildId, slug, png);
        const r: CaptureResult = {
          slug,
          storage_path: storagePath,
          duration_ms: Date.now() - start,
          error: null,
          console_errors: consoleErrors.length,
          console_error_samples: consoleErrors.slice(0, MAX_SAMPLES),
          network_failures: networkFailures.length,
          network_failure_samples: networkFailures.slice(0, MAX_SAMPLES),
          load_time_ms: loadTimeMs,
        };
        results[specKey] = r;
        await onSpecDone(spec, r);
      } catch (e: any) {
        const r: CaptureResult = {
          slug,
          storage_path: null,
          duration_ms: Date.now() - start,
          error: String(e?.message ?? e).slice(0, 500),
          console_errors: consoleErrors.length,
          console_error_samples: consoleErrors.slice(0, MAX_SAMPLES),
          network_failures: networkFailures.length,
          network_failure_samples: networkFailures.slice(0, MAX_SAMPLES),
          load_time_ms: loadTimeMs,
        };
        results[specKey] = r;
        await onSpecDone(spec, r);
      }
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
  return results;
}

/**
 * Execute one queued build end-to-end. Returns true if a build was processed
 * (so the caller can decide whether to loop), false if the queue was empty.
 */
export async function processOneBuild(sb: Sb): Promise<boolean> {
  // Backend-aware via services/compatData — Supabase or MSSQL based
  // on USE_MSSQL. The `sb` parameter is still threaded through because
  // we use it for Storage uploads further down (Phase 3 will move
  // those out too).
  const build = await claimNextQueuedBuild();
  if (!build) return false;

  console.log(
    `[compat] processing build ${build.id} (${build.browsers.length} browsers) → ${build.target_url}`
  );

  // Hard timeout — if Playwright hangs, at least don't leave the row stuck.
  const deadline = Date.now() + BUILD_OVERALL_TIMEOUT_MS;

  try {
    const pw = await loadPlaywright();

    // Group requested specs by engine so we launch each browser only once.
    const byEngine: Record<EngineKey, CompatBrowserSpec[]> = {
      chromium: [],
      firefox: [],
      webkit: [],
    };
    for (const spec of build.browsers) {
      if (spec.engine === "chromium" || spec.engine === "firefox" || spec.engine === "webkit") {
        byEngine[spec.engine].push(spec);
      }
    }

    const aggregateResults: Record<string, CaptureResult> = {};

    // Seed the screenshots array with one entry per requested spec — status
    // starts as "pending" (no storage_path, no error). The UI renders these
    // as empty placeholder cards so users see the build "shape" immediately.
    const buildSnapshot = (): CompatScreenshot[] =>
      build.browsers.map((spec) => {
        const specKey = `${spec.engine}|${spec.name}|${spec.viewport}|${spec.device ?? ""}`;
        const r = aggregateResults[specKey];
        return {
          engine: spec.engine,
          name: spec.name,
          viewport: spec.viewport,
          device: spec.device ?? null,
          storage_path: r?.storage_path ?? null,
          error: r?.error ?? null,
          duration_ms: r?.duration_ms ?? null,
          console_errors: r?.console_errors ?? null,
          console_error_samples: r?.console_error_samples ?? null,
          network_failures: r?.network_failures ?? null,
          network_failure_samples: r?.network_failure_samples ?? null,
          load_time_ms: r?.load_time_ms ?? null,
        };
      });

    // Track which spec is currently being processed so the UI can show
    // "Capturing X right now". We mark it by writing an in-progress entry
    // with no storage_path and no error.
    let currentSpec: CompatBrowserSpec | null = null;
    const onSpecStart = async (spec: CompatBrowserSpec) => {
      currentSpec = spec;
      await _updateBuildScreenshots(build.id, buildSnapshot());
    };
    const onSpecDone = async (spec: CompatBrowserSpec, _r: CaptureResult) => {
      currentSpec = null;
      await _updateBuildScreenshots(build.id, buildSnapshot());
    };

    // Touch the row once up-front so the UI sees the browser list even
    // before the first capture starts.
    await _updateBuildScreenshots(build.id, buildSnapshot());

    for (const engine of ["chromium", "firefox", "webkit"] as EngineKey[]) {
      if (byEngine[engine].length === 0) continue;
      if (Date.now() > deadline) {
        throw new Error(
          `Build timed out after ${BUILD_OVERALL_TIMEOUT_MS / 1000}s before ${engine} could run`
        );
      }
      try {
        const r = await runEngine(
          sb,
          build.id,
          build.target_url,
          engine,
          byEngine[engine],
          pw,
          onSpecStart,
          onSpecDone
        );
        Object.assign(aggregateResults, r);
      } catch (engineErr: any) {
        // Launch (or equivalent pre-spec) failure — attribute the error to
        // every spec that requested this engine and move on to the next
        // engine. This way a broken Firefox install doesn't block
        // Chromium + WebKit from running.
        console.error(
          `[compat] engine ${engine} failed — skipping its specs`,
          engineErr
        );
        const msg = String(engineErr?.message ?? engineErr).slice(0, 500);
        for (const spec of byEngine[engine]) {
          const specKey = `${spec.engine}|${spec.name}|${spec.viewport}|${spec.device ?? ""}`;
          const slug = slugify(
            `${spec.engine}-${spec.device ?? spec.viewport}-${spec.name}`
          );
          aggregateResults[specKey] = {
            slug,
            storage_path: null,
            duration_ms: 0,
            error: `Engine failed to launch: ${msg}`,
            console_errors: 0,
            console_error_samples: [],
            network_failures: 0,
            network_failure_samples: [],
            load_time_ms: null,
          };
        }
        // Persist the partial-failure so the UI shows the error immediately.
        await _updateBuildScreenshots(build.id, buildSnapshot());
      }
    }

    // Re-assemble final screenshots — same order as requested. Entries that
    // never ran (engine crashed before this spec) get "no result" as the
    // fallback error. We must check for `r === undefined` explicitly here:
    // `r?.error ?? "no result"` would replace a successful (null) error with
    // "no result", which made every captured screenshot look failed.
    const finalScreenshots: CompatScreenshot[] = build.browsers.map((spec) => {
      const specKey = `${spec.engine}|${spec.name}|${spec.viewport}|${spec.device ?? ""}`;
      const r = aggregateResults[specKey];
      return {
        engine: spec.engine,
        name: spec.name,
        viewport: spec.viewport,
        device: spec.device ?? null,
        storage_path: r?.storage_path ?? null,
        error: r === undefined ? "no result" : r.error,
        duration_ms: r?.duration_ms ?? null,
        console_errors: r?.console_errors ?? null,
        console_error_samples: r?.console_error_samples ?? null,
        network_failures: r?.network_failures ?? null,
        network_failure_samples: r?.network_failure_samples ?? null,
        load_time_ms: r?.load_time_ms ?? null,
      };
    });

    const anyCaptured = finalScreenshots.some((s) => s.storage_path);
    if (!anyCaptured) {
      const firstErr = finalScreenshots.find((s) => s.error)?.error ?? "unknown";
      await _markBuildFailed(
        build.id,
        `All browsers failed — first error: ${firstErr}`,
        finalScreenshots
      );
    } else {
      await _markBuildCompleted(build.id, finalScreenshots);
    }
    console.log(
      `[compat] build ${build.id} done (${finalScreenshots.filter((s) => s.storage_path).length}/${finalScreenshots.length} succeeded)`
    );
  } catch (e: unknown) {
    console.error(`[compat] build ${build.id} crashed`, e);
    const msg = e instanceof Error ? e.message : String(e);
    await _markBuildFailed(build.id, msg);
  }

  return true;
}

/**
 * Sweep any rows stuck in `running` for more than 10 minutes — only happens
 * if a worker crashed mid-build. Marks them failed so the UI unblocks.
 *
 * The `_sb` parameter is kept for signature compat with cronDaemon.ts;
 * the data access goes through services/compatData (USE_MSSQL aware).
 */
export async function reapStaleBuilds(_sb: Sb): Promise<void> {
  await _reapStaleBuilds();
}
