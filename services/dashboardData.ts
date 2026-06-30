/**
 * Backend-routing barrel for the dashboard's page-level queries.
 * See services/websites.ts for the design rationale.
 */
import { USE_MSSQL } from "@/lib/backend";
import * as supabaseImpl from "./dashboardData.supabase";
import * as mssqlImpl from "./dashboardData.mssql";

const impl = USE_MSSQL ? mssqlImpl : supabaseImpl;

export const getDownRoutes = impl.getDownRoutes;
export const getRecentDownAlerts = impl.getRecentDownAlerts;
export const getRecentRecoveredAlerts = impl.getRecentRecoveredAlerts;
export const getRoutesByIds = impl.getRoutesByIds;
export const getLatestCheckByWebsite = impl.getLatestCheckByWebsite;
export const getHourlyUptimeForWebsite = impl.getHourlyUptimeForWebsite;
export const listWebsiteNames = impl.listWebsiteNames;
export const listWebsiteNamesAndUrls = impl.listWebsiteNamesAndUrls;
export const listLogsPage = impl.listLogsPage;
export const listAlertsPage = impl.listAlertsPage;
export const searchRoutesForKeyword = impl.searchRoutesForKeyword;
export const getMonitoringLogsForRoutesInWindow =
  impl.getMonitoringLogsForRoutesInWindow;
export const listRouteIdsForWebsite = impl.listRouteIdsForWebsite;
export const listAlertsForExport = impl.listAlertsForExport;

export type {
  DownRoute,
  MinimalAlert,
  MinimalRoute,
  LatestCheckRow,
  HourlyUptimeRow,
  NameOnlyWebsite,
  NameAndUrlWebsite,
  ListLogsOptions,
  ListLogsResult,
  ListAlertsResult,
  AlertContextLog,
  ListAlertsForExportOptions,
} from "./dashboardData.supabase";
