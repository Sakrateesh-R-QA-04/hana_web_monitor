/** Drill into "fetch failed" — get the underlying cause via err.cause. */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

const targets = [
  "https://www.snapblooms.com/sitemap.xml",
  "https://www.janinesfloralcreations.com/sitemap.xml",
  "https://example.com/",          // sanity control — should work
  "https://www.google.com/",       // sanity control — should work
];

function describeCause(e: unknown, depth = 0): string {
  if (!e || depth > 5) return "";
  const a = e as { code?: string; errno?: string; message?: string; cause?: unknown };
  const parts: string[] = [];
  if (a.code) parts.push(`code=${a.code}`);
  if (a.errno) parts.push(`errno=${a.errno}`);
  if (a.message) parts.push(`msg=${a.message}`);
  const own = parts.join(" ");
  const nested = a.cause ? `\n${"  ".repeat(depth + 1)}cause: ${describeCause(a.cause, depth + 1)}` : "";
  return own + nested;
}

async function main() {
  for (const url of targets) {
    console.log(`\n=== ${url} ===`);
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await fetch(url, {
        redirect: "follow",
        signal: controller.signal,
        headers: { "user-agent": "MonitoringSystemBot/1.0 (+sitemap sync)" },
      });
      console.log(`  OK: status=${res.status} final=${res.url}`);
      const txt = await res.text();
      console.log(`  body length: ${txt.length}`);
    } catch (e) {
      console.log(`  FAIL: ${describeCause(e)}`);
    } finally {
      clearTimeout(t);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
