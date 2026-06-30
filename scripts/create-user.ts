/**
 * Create or update a user in dbo.hwm_users for NextAuth credentials login.
 *
 * Usage:
 *   npm run users:create -- --email=admin@example.com --password='S3cret!'
 *   npm run users:create -- --email=alice@hana.com --password='...' --name='Alice' --admin
 *
 * If the email already exists, the password (and optionally name/is_admin)
 * are UPDATED — handy for resetting a forgotten password.
 *
 * The bcrypt hash uses cost 12 by default — ~250ms per hash on a 2026
 * laptop, which is the right tradeoff vs brute-force resistance.
 */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import bcrypt from "bcrypt";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

const BCRYPT_COST = 12;

function parseArgs(): Record<string, string | true> {
  const out: Record<string, string | true> = {};
  for (const a of process.argv.slice(2)) {
    if (!a.startsWith("--")) continue;
    const [k, v] = a.slice(2).split("=");
    out[k] = v ?? true;
  }
  return out;
}

async function main() {
  const args = parseArgs();
  const email = String(args.email ?? "").trim().toLowerCase();
  const password = String(args.password ?? "");
  const name = typeof args.name === "string" ? args.name : null;
  const isAdmin = args.admin === true || args.admin === "true";

  if (!email || !password) {
    console.error(
      "Usage: npm run users:create -- --email=... --password='...' [--name=...] [--admin]"
    );
    process.exit(1);
  }
  if (password.length < 8) {
    console.error("Password must be at least 8 characters.");
    process.exit(1);
  }

  const { db, closeDb } = await import("../db/index.js");

  const password_hash = await bcrypt.hash(password, BCRYPT_COST);

  // Upsert: try insert; if email already exists, fall through to update.
  const existing = await db
    .selectFrom("hwm_users")
    .select(["id"])
    .where("email", "=", email)
    .executeTakeFirst();

  if (existing) {
    await db
      .updateTable("hwm_users")
      .set({
        password_hash,
        ...(name !== null ? { name } : {}),
        is_admin: isAdmin,
      })
      .where("id", "=", existing.id)
      .execute();
    console.log(`✓ updated user ${email} (id: ${existing.id})`);
  } else {
    const inserted = await db
      .insertInto("hwm_users")
      .values({
        email,
        password_hash,
        name,
        is_admin: isAdmin,
      })
      .output(["inserted.id"])
      .executeTakeFirstOrThrow();
    console.log(`✓ created user ${email} (id: ${inserted.id})`);
  }

  await closeDb();
}

main().catch((e) => {
  console.error("✗ failed:", e);
  process.exit(1);
});
