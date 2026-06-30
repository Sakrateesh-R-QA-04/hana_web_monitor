import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}
async function main() {
  const { db } = await import("../db/index.js");
  const settings = await db.selectFrom("hwm_app_settings").selectAll().execute();
  console.log("app_settings rows:");
  for (const r of settings) {
    const masked = r.value
      ? r.value.slice(0, 30) + "…" + r.value.slice(-8)
      : "(empty)";
    console.log(`  ${r.name.padEnd(20)} = ${masked}  (updated ${r.updated_at})`);
  }
  await db.destroy();
}
main().catch((e) => { console.error(e); process.exit(1); });
