/**
 * Backend-routing barrel for the global app_settings store.
 * Only meaningful under USE_MSSQL=1; the Supabase impl returns null /
 * throws on writes.
 */
import { USE_MSSQL } from "@/lib/backend";
import * as supabaseImpl from "./appSettings.supabase";
import * as mssqlImpl from "./appSettings.mssql";

const impl = USE_MSSQL ? mssqlImpl : supabaseImpl;

export const getSetting = impl.getSetting;
export const setSetting = impl.setSetting;

export type { AppSettingName } from "./appSettings.supabase";

export const APP_SETTINGS_AVAILABLE = USE_MSSQL;
