/**
 * Inspect a URL's redirect chain and scan the final response body for
 * client-side redirect markers (meta refresh / JS location). Helps
 * decide whether a route's "DOWN" is a real failure or a client-side
 * soft-404 that our HTTP-level probe can't see.
 *
 * Usage:
 *   npx tsx scripts/inspect-url.ts "https://example.com/some/path"
 */

async function main() {
  const arg = process.argv[2];
  if (!arg) {
    console.error('Usage: tsx scripts/inspect-url.ts "<URL>"');
    process.exit(1);
  }
  let current = arg;
  console.log("\n=== Manual-redirect chain ===");
  for (let hop = 0; hop < 8; hop++) {
    let res: Response;
    try {
      res = await fetch(current, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
        headers: { "user-agent": "MonitoringSystemBot/1.0 (+inspect)" },
        cache: "no-store",
      });
    } catch (e) {
      console.log(`  ${hop}. ${current}`);
      console.log(`     ✗ fetch error: ${e instanceof Error ? `${e.name}: ${e.message}` : e}`);
      // walk the cause chain for the underlying code
      let cur: unknown = e;
      for (let d = 0; d < 4 && cur && typeof cur === "object"; d++) {
        const c = (cur as { code?: unknown; cause?: unknown }).code;
        if (typeof c === "string") {
          console.log(`     cause code: ${c}`);
          break;
        }
        cur = (cur as { cause?: unknown }).cause;
      }
      return;
    }
    const loc = res.headers.get("location");
    console.log(`  ${hop}. ${current}  →  HTTP ${res.status}${loc ? ` Location: ${loc}` : ""}`);
    if (res.status >= 300 && res.status < 400 && loc) {
      try {
        current = new URL(loc, current).toString();
      } catch {
        console.log("     malformed Location header — stopping.");
        return;
      }
      continue;
    }

    // Terminal response. Scan body for meta refresh / JS redirect.
    let body: string;
    try {
      body = await res.text();
    } catch (e) {
      console.log(`  body read failed: ${e instanceof Error ? e.message : e}`);
      return;
    }
    console.log(`\n=== Body length: ${body.length} chars ===`);
    const head = body.slice(0, 8192);

    const metaRe = /<meta[^>]+http-equiv\s*=\s*["']?refresh["']?[^>]*content\s*=\s*["']([^"']+)["'][^>]*>/gi;
    const metas = [...head.matchAll(metaRe)];
    console.log("\n=== <meta refresh> matches ===");
    if (metas.length === 0) console.log("  (none)");
    for (const m of metas) console.log(`  ${m[0]}`);

    const jsRe = /(window\.location|location\.href|location\.replace|document\.location)\s*[=(]\s*['"]([^'"]+)['"]/gi;
    const jss = [...head.matchAll(jsRe)];
    console.log("\n=== JS location-redirect matches (first 8K) ===");
    if (jss.length === 0) console.log("  (none)");
    for (const m of jss) console.log(`  ${m[0]}`);

    console.log("\n=== Body excerpt (first 800 chars) ===");
    console.log(head.slice(0, 800).replace(/\s+/g, " ").trim());

    console.log(`\n=== Verdict ===`);
    if (res.status >= 400 && res.status <= 599) {
      if (metas.length > 0 || jss.length > 0) {
        console.log("  HTTP error + client-side redirect detected.");
        console.log("  → Browser would visually bounce away; our probe cannot follow.");
        console.log("  → Eligible for 'soft_404 via meta/JS refresh' classification (if we add it).");
      } else {
        console.log("  HTTP error + NO client-side redirect found in first 8K of body.");
        console.log("  → This is a real failure; the route is genuinely down/missing.");
      }
    } else if (res.status >= 200 && res.status < 300) {
      console.log("  Clean 2xx response — route is up at HTTP layer.");
    }
    return;
  }
  console.log("  ↺ stopped after 8 hops (redirect loop?)");
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
