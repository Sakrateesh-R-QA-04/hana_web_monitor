/**
 * Backend-routing barrel for the monitor service.
 * See services/websites.ts for the design rationale.
 *
 * The big public exports are `runMonitoringSweep` and `checkAndRecord`,
 * both called from `lib/cronDaemon.ts`. The pure helper `pingUrl` is
 * also exported (some test code imports it directly).
 */
import { USE_MSSQL } from "@/lib/backend";
import * as supabaseImpl from "./monitor.supabase";
import * as mssqlImpl from "./monitor.mssql";

const impl = USE_MSSQL ? mssqlImpl : supabaseImpl;

// Functions
export const pingUrl = impl.pingUrl;
export const checkAndRecord = impl.checkAndRecord;
export const runMonitoringSweep = impl.runMonitoringSweep;
export const getMonitorHeartbeat = impl.getMonitorHeartbeat;

// Type — same shape regardless of backend, so re-export from the
// Supabase impl (the original definition).
export type { CheckResult } from "./monitor.supabase";
