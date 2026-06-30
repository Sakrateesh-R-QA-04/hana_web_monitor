/** One-shot diagnostic: how many sites does each sitemap-sync path touch? */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

async function main() {
  const { db } = await import("../db/index.js");
  const { sql } = await import("kysely");

  const totalRow = await sql<{ n: number }>`
    SELECT COUNT(*) AS n FROM dbo.hwm_websites WHERE is_active = 1
  `.execute(db);
  const total = Number(totalRow.rows[0]?.n ?? 0);

  const optedInRow = await sql<{ n: number }>`
    SELECT COUNT(*) AS n FROM dbo.hwm_websites
    WHERE is_active = 1 AND sitemap_auto_sync = 1
  `.execute(db);
  const optedIn = Number(optedInRow.rows[0]?.n ?? 0);

  const recent = await sql<{
    name: string;
    sitemap_auto_sync: 0 | 1;
    last_synced_at: Date | null;
    sitemap_last_status: string | null;
    sitemap_sync_interval_hours: number | null;
  }>`
    SELECT TOP 10 name, sitemap_auto_sync, last_synced_at,
                  sitemap_last_status, sitemap_sync_interval_hours
    FROM dbo.hwm_websites
    WHERE is_active = 1
    ORDER BY last_synced_at DESC
  `.execute(db);

  console.log(`Active websites: ${total}`);
  console.log(`  with per-site sitemap_auto_sync=ON:  ${optedIn}`);
  console.log(`  with per-site sitemap_auto_sync=OFF: ${total - optedIn}`);
  console.log();
  console.log("Most recently synced (Top 10):");
  for (const r of recent.rows) {
    const autoSync = r.sitemap_auto_sync ? "ON " : "OFF";
    console.log(
      `  ${String(r.name).padEnd(40)} auto=${autoSync}  interval=${r.sitemap_sync_interval_hours ?? "—"}h  last=${r.last_synced_at ?? "—"}  status=${r.sitemap_last_status ?? "—"}`
    );
  }

  await db.destroy();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
