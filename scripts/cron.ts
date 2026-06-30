/**
 * Optional external cron runner.
 *
 * With Next.js 14+ instrumentation (see `instrumentation.ts`), the Next.js
 * dev server auto-starts the uptime monitor, compat worker, and nightly
 * cleanup in-process — so `npm run cron` is **no longer required** for
 * local development. Just `npm run dev` and everything works.
 *
 * This script exists for deployments where the Next.js server itself
 * can't hold long-running work (Vercel serverless, scale-to-zero hosts,
 * etc.). Run it on a separate always-on machine and set
 * `DISABLE_INTERNAL_CRON=1` on the Next.js host so the two don't fight.
 *
 * The compat worker is intentionally NOT here — Playwright only runs
 * alongside the Next.js server's own process via instrumentation.
 */
import cron from "node-cron";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

loadEnvFile(".env.local");
loadEnvFile(".env");

const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
const SECRET = process.env.CRON_SECRET;

if (!SECRET) {
  console.error(
    "CRON_SECRET env var is required. Add it to .env.local (same value as the one the app uses)."
  );
  process.exit(1);
}

/**
 * Drill through the error causes to find the underlying cause code like
 * ECONNREFUSED / ENOTFOUND / ETIMEDOUT. Node's fetch wraps these inside
 * AggregateError[.cause] so the naive `e.code` check misses them.
 */
function underlyingCode(e: unknown): string | null {
  let cur: any = e;
  while (cur) {
    if (typeof cur.code === "string") return cur.code;
    if (Array.isArray(cur.errors) && cur.errors.length > 0) cur = cur.errors[0];
    else if (cur.cause) cur = cur.cause;
    else return null;
  }
  return null;
}

async function hit(path: string, label: string) {
  const start = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 120_000);
  try {
    const res = await fetch(`${APP_URL}${path}`, {
      method: "POST",
      headers: { "x-cron-secret": SECRET! },
      signal: controller.signal,
    });
    const body = await res.json().catch(() => ({}));
    const ms = Date.now() - start;
    console.log(`[${label}] ${new Date().toISOString()} (${ms}ms)`, body);
  } catch (e) {
    const code = underlyingCode(e);
    if (code === "ECONNREFUSED") {
      console.warn(
        `[${label}] skipped — ${APP_URL} refused connection (is your Next.js server running? try \`npm run dev\`)`
      );
    } else if (code === "ENOTFOUND") {
      console.warn(
        `[${label}] skipped — DNS lookup failed for ${APP_URL}. Check NEXT_PUBLIC_APP_URL in .env.local`
      );
    } else if (code === "ABORT_ERR" || (e as any)?.name === "AbortError") {
      console.warn(`[${label}] timed out after 120s`);
    } else {
      console.error(`[${label}] failed`, e);
    }
  } finally {
    clearTimeout(timeout);
  }
}

const tick = () => hit("/api/cron/monitor", "monitor");
const cleanup = () => hit("/api/cron/cleanup", "cleanup");
const refreshStats = () => hit("/api/cron/refresh-uptime-stats", "stats");

console.log(`[cron] scheduling every minute → ${APP_URL}/api/cron/monitor`);
console.log(`[cron] scheduling every 5 min → ${APP_URL}/api/cron/refresh-uptime-stats`);
console.log(`[cron] scheduling daily at 03:00 → ${APP_URL}/api/cron/cleanup`);
console.log(
  `[cron] note: with Next.js instrumentation enabled (default), the app already runs these in-process — this external runner is redundant unless DISABLE_INTERNAL_CRON=1 is set on the app.`
);
cron.schedule("* * * * *", tick);
cron.schedule("*/5 * * * *", refreshStats);
cron.schedule("0 3 * * *", cleanup);

// Kick one off immediately so you don't have to wait a minute.
tick();
refreshStats();

/**
 * Minimal .env parser — loads KEY=VALUE pairs without overwriting vars that
 * are already set in the environment. Avoids a dotenv dependency.
 */
function loadEnvFile(relativePath: string) {
  try {
    const text = readFileSync(resolve(process.cwd(), relativePath), "utf8");
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      if (!key || process.env[key] !== undefined) continue;
      let value = line.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      process.env[key] = value;
    }
  } catch {
    // File missing is fine — env vars may be provided another way.
  }
}
