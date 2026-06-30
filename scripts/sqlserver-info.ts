/**
 * Probe SQL Server for edition / agent / external-REST capability.
 * Tells you which scheduling options are available.
 *
 *   npm run db:info
 */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { sql } from "kysely";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

async function main() {
  const { db } = await import("../db/index.js");

  const r = await sql<{
    edition: string;
    productVersion: string;
    productLevel: string;
    engineEdition: number;
    isAgentRunning: number | null;
    serverName: string;
  }>`
    SELECT
      CAST(SERVERPROPERTY('Edition') AS NVARCHAR(200))         AS edition,
      CAST(SERVERPROPERTY('ProductVersion') AS NVARCHAR(50))   AS productVersion,
      CAST(SERVERPROPERTY('ProductLevel') AS NVARCHAR(50))     AS productLevel,
      CAST(SERVERPROPERTY('EngineEdition') AS INT)             AS engineEdition,
      CAST(SERVERPROPERTY('IsHadrEnabled') AS INT)             AS isAgentRunning,
      CAST(SERVERPROPERTY('ServerName') AS NVARCHAR(200))      AS serverName
  `.execute(db);
  const row = r.rows[0];

  console.log("═══ SQL Server capabilities ═══");
  console.log(`Server         : ${row.serverName}`);
  console.log(`Edition        : ${row.edition}`);
  console.log(`Version        : ${row.productVersion} (${row.productLevel})`);

  // EngineEdition values:
  //   1 = Personal/Desktop  2 = Standard  3 = Enterprise  4 = Express
  //   5 = Azure SQL DB      6 = Azure SQL DW  8 = Azure Managed Instance
  const engineEdition = row.engineEdition;
  const isExpress = engineEdition === 4 || /Express/i.test(row.edition);
  const isAzureSql = engineEdition === 5 || engineEdition === 8;

  console.log("");
  console.log("Scheduling options:");

  // SQL Server Agent — present in Standard/Enterprise/Developer, NOT Express
  if (isExpress) {
    console.log("  ✗ SQL Server Agent      (not available on Express edition)");
  } else if (isAzureSql) {
    console.log("  ⚠ SQL Server Agent      (Azure SQL DB uses Elastic Jobs instead)");
  } else {
    console.log("  ✓ SQL Server Agent      (available)");
    // Check whether SQL Agent service is actually running
    try {
      const a = await sql<{ status: string }>`
        SELECT CASE WHEN status_desc IS NOT NULL THEN status_desc ELSE 'unknown' END AS status
        FROM sys.dm_server_services WHERE servicename LIKE 'SQL Server Agent%'
      `.execute(db);
      if (a.rows.length === 0) {
        console.log("    └─ service status   unknown");
      } else {
        console.log(`    └─ service status   ${a.rows[0].status}`);
      }
    } catch {
      console.log("    └─ service status   could not query (need VIEW SERVER STATE)");
    }
  }

  // sp_invoke_external_rest_endpoint — SQL Server 2022+ (build 16.x+) and Azure SQL
  const major = parseInt(row.productVersion.split(".")[0] ?? "0", 10);
  const hasRestEp = major >= 16;
  if (hasRestEp) {
    console.log("  ✓ sp_invoke_external_rest_endpoint  (SQL Server 2022+)");
    // The proc requires the database scoped configuration to be enabled
    try {
      const cfg = await sql<{ value: number }>`
        SELECT CAST(value AS INT) AS value
        FROM sys.database_scoped_configurations
        WHERE name = 'REST_INVOCATION_ENABLED'
      `.execute(db);
      if (cfg.rows.length === 0) {
        console.log("    └─ enable with: ALTER DATABASE SCOPED CONFIGURATION SET REST_INVOCATION_ENABLED = ON;");
      } else {
        const on = cfg.rows[0].value === 1;
        console.log(`    └─ REST_INVOCATION_ENABLED = ${on ? "ON ✓" : "OFF — run: ALTER DATABASE SCOPED CONFIGURATION SET REST_INVOCATION_ENABLED = ON;"}`);
      }
    } catch {
      console.log("    └─ could not query database scoped config");
    }
  } else {
    console.log(`  ✗ sp_invoke_external_rest_endpoint  (need SQL Server 2022+; you're on ${row.productVersion})`);
  }

  console.log("  ✓ Windows Task Scheduler           (always available)");

  console.log("");
  console.log("Recommendation:");
  if (isExpress && hasRestEp) {
    console.log("  • Retention cleanup → Windows Task Scheduler  (Agent unavailable)");
    console.log("  • OR call retention via sp_invoke_external_rest_endpoint from a different scheduler");
    console.log("  • Node-side cron   → run as a Windows Service (NSSM) or Scheduled Task");
  } else if (isExpress) {
    console.log("  • Everything → Windows Task Scheduler / NSSM");
  } else {
    console.log("  • Retention cleanup → SQL Server Agent job (hourly EXEC dbo.hwm_run_monitoring_cleanup)");
    console.log("  • Node-side cron   → run as a Windows Service (NSSM) or Scheduled Task");
    if (hasRestEp) {
      console.log("  • Optionally: SQL Agent + sp_invoke_external_rest_endpoint → /api/cron/* endpoints");
    }
  }

  await db.destroy();
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
