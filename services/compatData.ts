/**
 * Backend-routing barrel for compat-build data-access helpers.
 * See services/websites.ts for the design rationale.
 */
import { USE_MSSQL } from "@/lib/backend";
import * as supabaseImpl from "./compatData.supabase";
import * as mssqlImpl from "./compatData.mssql";

const impl = USE_MSSQL ? mssqlImpl : supabaseImpl;

export const claimNextQueuedBuild = impl.claimNextQueuedBuild;
export const markBuildFailed = impl.markBuildFailed;
export const markBuildCompleted = impl.markBuildCompleted;
export const updateBuildScreenshots = impl.updateBuildScreenshots;
export const reapStaleBuilds = impl.reapStaleBuilds;
export const createBuild = impl.createBuild;
export const listRecentBuilds = impl.listRecentBuilds;
export const getBuildById = impl.getBuildById;

export type { CreateBuildInput } from "./compatData.supabase";
