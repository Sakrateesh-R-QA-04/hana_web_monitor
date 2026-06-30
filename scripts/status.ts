/**
 * One-shot diagnostic. Prints monitoring state and probes each site's sitemap
 * so you can tell why routes are (or aren't) being discovered.
 *
 *   npm run status
 */
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

loadEnvFile(".env.local");
loadEnvFile(".env");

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
    /* ignore */
  }
}

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
    process.exit(1);
  }
  const sb = createClient(url, key, { auth: { persistSession: false } });

  const [
    { count: siteCount },
    { count: routeCount },
    { count: logCount },
    { data: websites },
    latest,
  ] = await Promise.all([
    sb.from("websites").select("id", { count: "exact", head: true }),
    sb.from("routes").select("id", { count: "exact", head: true }),
    sb.from("monitoring_logs").select("id", { count: "exact", head: true }),
    sb.from("websites").select("*"),
    sb
      .from("monitoring_logs")
      .select("checked_at, status, status_code, response_ms, route_id")
      .order("checked_at", { ascending: false })
      .limit(5),
  ]);

  console.log(`websites     : ${siteCount ?? 0}`);
  console.log(`routes       : ${routeCount ?? 0}`);
  console.log(`logs (total) : ${logCount ?? 0}`);

  // Migration sanity checks — each row is a piece of schema we need.
  console.log("\nschema checks:");
  const migChecks: Array<[string, () => Promise<string>]> = [
    [
      "websites.alert_threshold column (migration 001)",
      async () => {
        const { error } = await sb.from("websites").select("alert_threshold").limit(1);
        return error ? `MISSING — ${error.message}` : "ok";
      },
    ],
    [
      "cron_heartbeats table (migration 001)",
      async () => {
        const { error } = await sb.from("cron_heartbeats").select("name").limit(1);
        return error ? `MISSING — ${error.message}` : "ok";
      },
    ],
    [
      "seo_audits table (migration 002)",
      async () => {
        const { error } = await sb.from("seo_audits").select("id").limit(1);
        return error ? `MISSING — ${error.message}` : "ok";
      },
    ],
    [
      "seo_issues table (migration 002)",
      async () => {
        const { error } = await sb.from("seo_issues").select("id").limit(1);
        return error ? `MISSING — ${error.message}` : "ok";
      },
    ],
    [
      "logs_for_website() RPC (migration 003)",
      async () => {
        const { error } = await sb.rpc("logs_for_website", {
          p_website_id: "00000000-0000-0000-0000-000000000000",
          p_limit: 1,
        });
        return error
          ? `MISSING — ${error.message}`
          : "ok";
      },
    ],
    [
      "alerts_for_website() RPC (migration 003)",
      async () => {
        const { error } = await sb.rpc("alerts_for_website", {
          p_website_id: "00000000-0000-0000-0000-000000000000",
          p_limit: 1,
        });
        return error
          ? `MISSING — ${error.message}`
          : "ok";
      },
    ],
  ];
  for (const [label, check] of migChecks) {
    const result = await check();
    console.log(`  ${label.padEnd(50)} ${result}`);
  }

  for (const w of websites ?? []) {
    // Tolerate old schema (column was `url`) so this script stays useful.
    const base = (w as any).base_url ?? (w as any).url;
    const label = base ?? "<no base URL>";
    console.log(
      `\nsite: ${w.name}  ${label}  [${w.is_active ? "ACTIVE" : "PAUSED"}]`
    );
    console.log(`  sitemap_url   : ${w.sitemap_url ?? "(default /sitemap.xml)"}`);
    console.log(`  last_synced_at: ${w.last_synced_at ?? "never"}`);

    if (!base) {
      console.log(
        "  sitemap probe : SKIPPED — base URL is missing. Re-run supabase/schema.sql and add the site again."
      );
      continue;
    }

    const target = w.sitemap_url ?? new URL("/sitemap.xml", base).toString();
    try {
      const res = await fetch(target, { method: "GET" });
      const body = await res.text();
      const locs = (body.match(/<loc>/gi) ?? []).length;
      console.log(
        `  sitemap probe : HTTP ${res.status}, ${body.length} bytes, ${locs} <loc> entries`
      );
      if (res.status >= 400 || locs === 0) {
        const snippet = body.replace(/\s+/g, " ").slice(0, 200);
        console.log(`  response head : ${snippet}`);
      }
    } catch (e: any) {
      console.log(`  sitemap probe : ERROR ${e.message}`);
    }
  }

  const rows = latest.data ?? [];
  if (rows.length > 0) {
    console.log("\nmost recent checks:");
    for (const l of rows) {
      const age = Math.round((Date.now() - new Date(l.checked_at).getTime()) / 1000);
      console.log(
        `  ${l.checked_at}  ${l.status.padEnd(4)}  HTTP ${l.status_code ?? "—"}  ${
          l.response_ms ?? "—"
        } ms  (${age}s ago)`
      );
    }
  } else {
    console.log("\nno logs yet — nothing has been checked.");
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
