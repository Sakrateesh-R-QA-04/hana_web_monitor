/**
 * Backend-routing barrel for the sitemap auto-sync daemon tick.
 * See services/websites.ts for the design rationale.
 */
import { USE_MSSQL } from "@/lib/backend";
import * as supabaseImpl from "./sitemapSync.supabase";
import * as mssqlImpl from "./sitemapSync.mssql";

const impl = USE_MSSQL ? mssqlImpl : supabaseImpl;

export const syncOneWebsite = impl.syncOneWebsite;
export const runSitemapSyncTick = impl.runSitemapSyncTick;
export const runSitemapSyncForAllSites = impl.runSitemapSyncForAllSites;

export type { SitemapAutoSyncResult } from "./sitemapSync.supabase";
