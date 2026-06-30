/**
 * Backend-routing barrel for the long-down notifier daemon tick.
 * See services/websites.ts for the design rationale.
 */
import { USE_MSSQL } from "@/lib/backend";
import * as supabaseImpl from "./longDownNotifier.supabase";
import * as mssqlImpl from "./longDownNotifier.mssql";

const impl = USE_MSSQL ? mssqlImpl : supabaseImpl;

export const notifyLongDownAlerts = impl.notifyLongDownAlerts;
