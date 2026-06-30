/**
 * One-shot diagnostic: dump SQL Server's current activity for the
 * connections coming from this app. Shows what's running, blocking,
 * and waiting — the lens we need when monitor sweeps are stalled.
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
  const { sql } = await import("kysely");

  console.log("\n=== Active requests (top 20 by wait_time) ===");
  const reqs = await sql<{
    session_id: number;
    status: string;
    command: string;
    blocking_session_id: number;
    wait_time: number;
    wait_type: string | null;
    cpu_time: number;
    total_elapsed_time: number;
    sql_text: string | null;
  }>`
    SELECT TOP 20
      r.session_id,
      r.status,
      r.command,
      r.blocking_session_id,
      r.wait_time,
      r.wait_type,
      r.cpu_time,
      r.total_elapsed_time,
      LEFT(t.text, 140) AS sql_text
    FROM sys.dm_exec_requests r WITH (READUNCOMMITTED)
    OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) t
    WHERE r.session_id > 50
    ORDER BY r.wait_time DESC
  `.execute(db);
  for (const r of reqs.rows) {
    console.log(
      `  sid=${r.session_id} status=${r.status} cmd=${r.command} block_by=${r.blocking_session_id} wait=${r.wait_time}ms type=${r.wait_type} elapsed=${r.total_elapsed_time}ms`
    );
    if (r.sql_text) console.log(`     SQL: ${r.sql_text.replace(/\s+/g, " ").trim()}`);
  }

  console.log("\n=== Blocking chain summary ===");
  const blocks = await sql<{
    blocker: number;
    victims: number;
  }>`
    SELECT blocking_session_id AS blocker, COUNT(*) AS victims
    FROM sys.dm_exec_requests WITH (READUNCOMMITTED)
    WHERE blocking_session_id <> 0
    GROUP BY blocking_session_id
    ORDER BY victims DESC
  `.execute(db);
  if (blocks.rows.length === 0) {
    console.log("  (no blocking)");
  } else {
    for (const b of blocks.rows) {
      console.log(`  sid ${b.blocker} blocks ${b.victims} other session(s)`);
    }
  }

  console.log("\n=== Connection count by client app ===");
  const conns = await sql<{
    program_name: string;
    cnt: number;
    active: number;
  }>`
    SELECT
      ISNULL(program_name, '(none)') AS program_name,
      COUNT(*) AS cnt,
      SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) AS active
    FROM sys.dm_exec_sessions WITH (READUNCOMMITTED)
    WHERE session_id > 50
    GROUP BY program_name
    ORDER BY cnt DESC
  `.execute(db);
  for (const c of conns.rows) {
    console.log(`  ${c.program_name}: ${c.cnt} session(s) (${c.active} active)`);
  }

  await db.destroy();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
