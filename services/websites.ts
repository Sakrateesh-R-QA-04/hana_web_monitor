/**
 * Backend-routing barrel for the websites service.
 *
 * This file is the public API that pages and API routes import from
 * (`@/services/websites`). It dispatches at module-load time to either
 * the Supabase implementation or the MSSQL implementation based on the
 * USE_MSSQL env var (read once via lib/backend.ts).
 *
 * Why a barrel rather than rewriting every import site:
 *   - Existing `import { listWebsites } from "@/services/websites"`
 *     statements keep working unchanged.
 *   - Flipping the backend is a single env var, no code edits, no
 *     rebuild — perfect for a phased migration.
 *   - The barrel also makes it easy to delete `websites.supabase.ts`
 *     once Phase 4 cleanup is done.
 *
 * Both implementations export the same function names with compatible
 * signatures. If they ever diverge, this barrel will surface the
 * mismatch as a TypeScript compile error.
 *
 * Schemas + types are re-exported from the Supabase impl because they
 * have no backend-specific code — they're just zod validators and TS
 * types. Keeping them in one place avoids accidental drift.
 */
import { USE_MSSQL } from "@/lib/backend";
import * as supabaseImpl from "./websites.supabase";
import * as mssqlImpl from "./websites.mssql";

const impl = USE_MSSQL ? mssqlImpl : supabaseImpl;

// ── Functions — explicit re-exports preserve types per impl. ─────────
export const listWebsites = impl.listWebsites;
export const getWebsite = impl.getWebsite;
export const getWebsiteByBaseUrl = impl.getWebsiteByBaseUrl;
export const createWebsite = impl.createWebsite;
export const updateWebsite = impl.updateWebsite;
export const deleteWebsite = impl.deleteWebsite;
export const getWebsiteStats = impl.getWebsiteStats;
export const getRecentAlerts = impl.getRecentAlerts;
export const getLogsForWebsite = impl.getLogsForWebsite;

// ── Schemas + types — same definition regardless of backend ──────────
export {
  websiteInputSchema,
  websiteUpdateSchema,
} from "./websites.supabase";
export type {
  WebsiteInput,
  WebsiteUpdate,
} from "./websites.supabase";
