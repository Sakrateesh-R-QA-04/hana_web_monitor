/**
 * List all users in dbo.hwm_users — quick diagnostic for confirming
 * NextAuth login is set up correctly.
 *
 *   npm run users:list
 */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

async function main() {
  const { db } = await import("../db/index.js");
  const rows = await db
    .selectFrom("hwm_users")
    .select(["id", "email", "name", "is_admin", "created_at"])
    .orderBy("created_at", "asc")
    .execute();

  if (rows.length === 0) {
    console.log("No users in dbo.hwm_users yet.");
    console.log(
      "Create one with:\n  npm run users:create -- --email=you@example.com --password='<strong>'"
    );
  } else {
    console.log(`${rows.length} user(s):\n`);
    for (const u of rows) {
      const admin = u.is_admin ? "  [admin]" : "";
      console.log(
        `  ${u.email}${admin}\n    id: ${u.id}\n    name: ${u.name ?? "(none)"}\n    created: ${u.created_at}`
      );
    }
  }

  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
