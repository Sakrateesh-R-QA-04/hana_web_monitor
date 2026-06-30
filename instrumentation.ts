/**
 * Next.js instrumentation hook. Fires once when the server process boots
 * (both `next dev` and `next start`). We use it to auto-start the
 * background daemon — uptime monitor, compat worker, nightly cleanup —
 * so users don't need to run a separate `npm run cron` process.
 *
 * The `register` function is called at most twice — once for the Node
 * runtime and once for the Edge runtime. We only want the Node one since
 * the daemon uses Playwright + long-lived intervals that can't work on
 * Edge. The `NEXT_RUNTIME` env var tells us which is booting.
 *
 * Enable with `experimental.instrumentationHook: true` in next.config.js
 * (already set). Disable the daemon entirely with DISABLE_INTERNAL_CRON=1.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startDaemon } = await import("@/lib/cronDaemon");
  startDaemon();
}
