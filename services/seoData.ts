/**
 * Backend-routing barrel for the SEO data-access helpers.
 * See services/websites.ts for the design rationale.
 */
import { USE_MSSQL } from "@/lib/backend";
import * as supabaseImpl from "./seoData.supabase";
import * as mssqlImpl from "./seoData.mssql";

const impl = USE_MSSQL ? mssqlImpl : supabaseImpl;

export const createSeoAudit = impl.createSeoAudit;
export const insertSeoIssues = impl.insertSeoIssues;
export const markSeoAuditDone = impl.markSeoAuditDone;
export const markSeoAuditFailed = impl.markSeoAuditFailed;
export const getLatestAudit = impl.getLatestAudit;
export const listRecentAudits = impl.listRecentAudits;
export const getAuditById = impl.getAuditById;
export const getIssuesForAudit = impl.getIssuesForAudit;
export const listFinishedAuditsSince = impl.listFinishedAuditsSince;
export const listSeoOverview = impl.listSeoOverview;

export type {
  SeoAuditRow,
  SeoIssueInsert,
  SeoOverviewRow,
} from "./seoData.supabase";
