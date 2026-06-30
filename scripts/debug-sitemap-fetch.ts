/**
 * Directly fetch failing sitemap URLs with the SAME code path the
 * real sync uses (services/sitemap.ts::fetchSitemapPaths). Tells us
 * exactly what the parser is seeing vs what the server returns.
 */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

const targets = [
  { base: "https://www.snapblooms.com", sitemap: "https://www.snapblooms.com/sitemap.xml" },
  { base: "https://www.janinesfloralcreations.com", sitemap: "https://www.janinesfloralcreations.com/sitemap.xml" },
  { base: "https://www.sanbrunoflowers.com", sitemap: "https://www.sanbrunoflowers.com/sitemap.xml" },
];

async function probe(url: string) {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(url, {
      redirect: "follow",
      signal: controller.signal,
      headers: { "user-agent": "MonitoringSystemBot/1.0 (+sitemap sync)" },
      cache: "no-store",
    });
    const body = await res.text();
    const ct = res.headers.get("content-type");
    const final = res.url;
    return { status: res.status, contentType: ct, finalUrl: final, body };
  } catch (e) {
    return { error: (e as Error).message };
  } finally {
    clearTimeout(t);
  }
}

async function main() {
  for (const t of targets) {
    console.log(`\n=== ${t.sitemap} ===`);
    const probed = await probe(t.sitemap);
    if ("error" in probed) {
      console.log(`  fetch error: ${probed.error}`);
      continue;
    }
    console.log(`  status:      ${probed.status}`);
    console.log(`  content-type ${probed.contentType}`);
    console.log(`  final url:   ${probed.finalUrl}`);
    console.log(`  body length: ${probed.body.length}`);
    console.log(`  first 400 chars:`);
    console.log(probed.body.slice(0, 400).split("\n").map((l) => "    " + l).join("\n"));
    const locCount = (probed.body.match(/<loc>/gi) ?? []).length;
    const sitemapIdx = /<sitemapindex[\s>]/i.test(probed.body);
    console.log(`  <loc> tags:  ${locCount}`);
    console.log(`  is index?:   ${sitemapIdx}`);

    // Use the actual code path
    console.log(`  --- running fetchSitemapPaths ---`);
    const { fetchSitemapPaths } = await import("@/services/sitemap");
    try {
      const r = await fetchSitemapPaths(t.base);
      console.log(`  paths: ${r.paths.length}, total: ${r.total}, truncated: ${r.truncated}, notModified: ${r.notModified}`);
    } catch (e) {
      console.log(`  fetchSitemapPaths threw: ${(e as Error).message}`);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
