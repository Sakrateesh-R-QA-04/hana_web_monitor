/**
 * Backend-routing barrel for the routes service.
 * See services/websites.ts for the design rationale.
 */
import { USE_MSSQL } from "@/lib/backend";
import * as supabaseImpl from "./routes.supabase";
import * as mssqlImpl from "./routes.mssql";

const impl = USE_MSSQL ? mssqlImpl : supabaseImpl;

export const listRoutes = impl.listRoutes;
export const getRoute = impl.getRoute;
export const addRoute = impl.addRoute;
export const updateRoute = impl.updateRoute;
export const deleteRoute = impl.deleteRoute;
export const getRouteStats = impl.getRouteStats;
export const getRouteLogs = impl.getRouteLogs;
export const getRouteAlerts = impl.getRouteAlerts;
export const getLastDowntimeForRoute = impl.getLastDowntimeForRoute;
export const syncSitemap = impl.syncSitemap;
export const requeueRoutesForRecheck = impl.requeueRoutesForRecheck;

// SyncSitemapResult is the only public type — re-export from the
// Supabase impl since it's identical between backends.
export type { SyncSitemapResult } from "./routes.supabase";
