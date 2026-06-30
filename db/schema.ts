/**
 * Type definitions for the MSSQL database, used by Kysely for query
 * type safety. Mirrors the table layout we created in MSSQL.
 *
 * Why Kysely (not Drizzle): Drizzle ORM doesn't ship MSSQL/SQL Server
 * support yet — only Postgres, MySQL, SQLite, SingleStore, Gel. Kysely
 * has had Tedious-based MSSQL support for years and is otherwise the
 * closest analog: type-safe SQL query builder, no heavy ORM machinery,
 * lets us write SQL-flavored TypeScript that compiles to parameterized
 * queries.
 *
 * One-time mental model:
 *   * `Database` = top-level interface mapping table-name → row type.
 *   * Each table type uses Kysely's `Selectable` / `Insertable` /
 *     `Updateable` helpers to express which columns are auto-populated
 *     (timestamps, identities, server-defaults).
 *   * Pass `Database` to `Kysely<Database>` and every query gets full
 *     type-checking — wrong column name = compile error.
 *
 * Important: column names match the MSSQL DDL exactly (snake_case),
 * so existing JSON shapes the app passes around don't need renaming.
 */
import type { ColumnType, Generated, JSONColumnType } from "kysely";

// ── Helpers ──────────────────────────────────────────────────────────
// `Generated<T>` = column we don't insert ourselves (server default,
// IDENTITY, etc.). Selecting returns T; inserting allows omitting it.
//
// `ColumnType<S, I, U>` = explicit Select/Insert/Update types.
//
// IMPORTANT: timestamps SELECT as `string` (ISO 8601). Tedious actually
// returns `Date` objects, but every service file pipes results through
// `db/serialize.ts::serializeDates` which converts to ISO before
// returning to callers — matching the Supabase string shape exactly.
// So consumer code (pages, components) sees strings always, and the
// MSSQL ↔ Supabase swap is invisible.
type Timestamp = ColumnType<string, Date | string | undefined, Date | string>;
type AutoTimestamp = ColumnType<string, never, Date | string>;

// JSON columns — stored as nvarchar(max) in MSSQL, parsed/serialized
// in the service layer. Kysely's JSONColumnType expects T on select,
// `string | T` on insert/update (we accept either pre-stringified or
// a real object — the helpers in db/json.ts handle conversion).
type Json<T extends object | null> = JSONColumnType<T, string | T, string | T>;

// ── websites ─────────────────────────────────────────────────────────
export interface WebsitesTable {
  id: Generated<string>;
  user_id: string;
  name: string;
  base_url: string;
  staging_url: string | null;

  interval_minutes: Generated<1 | 5 | 10 | 15 | 30 | 60>;
  alert_threshold: Generated<number>;
  is_active: Generated<boolean>;
  alert_email: string | null;
  sitemap_url: string | null;
  last_synced_at: Timestamp | null;

  // Go-live checklist config
  redirect_map: Json<RedirectMapEntry[]> | null;
  category_url_pattern: string | null;
  product_url_pattern: string | null;
  min_products_per_category: Generated<number>;

  // (Slack integration moved to dbo.hwm_app_settings(name='slack_webhook_url')
  //  in migration 006. The previous per-site column has been dropped.)

  // Sitemap auto-sync
  sitemap_auto_sync: Generated<boolean>;
  sitemap_sync_interval_hours: Generated<number>;
  sitemap_etag: string | null;
  sitemap_last_modified: string | null;
  // Migration 010 — narrow JSON summary (counts only). The full diff
  // (URL arrays) lives in dbo.hwm_sitemap_diffs.diff_json keyed by website_id.
  sitemap_last_diff_summary: Json<SitemapDiffSummary> | null;
  sitemap_last_error: string | null;
  sitemap_last_status: "ok" | "unchanged" | "error" | null;

  // Migration 013 — when the redirect-detection probe last ran for
  // this site. Cadence source: the monitor sweep checks
  //   now - last_redirect_check_at >= interval_minutes * 60s
  // to decide whether to re-probe. NULL = never run; due immediately.
  last_redirect_check_at: Timestamp | null;

  created_at: AutoTimestamp;
  updated_at: AutoTimestamp;
}

export type RedirectMapEntry = {
  old: string;
  expected?: string | null;
};

// Full diff payload — what dbo.hwm_sitemap_diffs.diff_json stores. The
// historical view of "what changed in this sync." The UI never displays
// the URL arrays directly, but they're preserved here for retro lookups.
export type SitemapDiff = {
  at: string;
  added: string[];
  deactivated: string[];
  reactivated: string[];
  total: number;
  truncated: boolean;
};

// Narrow summary — what dbo.hwm_websites.sitemap_last_diff_summary stores.
// Counts only; ~150 bytes vs the 200B–74KB blob the old column held.
// `truncated` is 0|1 because SQL Server's FOR JSON emits BIT as 0/1
// (the backfill migration produces this shape), and the writer matches
// it explicitly so backfilled and freshly-written rows are identical.
export type SitemapDiffSummary = {
  at: string;
  added: number;
  deactivated: number;
  reactivated: number;
  total: number;
  truncated: 0 | 1;
};

// ── routes ───────────────────────────────────────────────────────────
export interface RoutesTable {
  id: Generated<string>;
  website_id: string;
  path: string;
  is_active: Generated<boolean>;
  last_checked_at: Timestamp | null;
  last_status: "UP" | "DOWN" | null;
  created_at: AutoTimestamp;
}

// ── rules.csv: redirect rules + per-site fetch status (migration 015) ─
// Publishers can expose an /rules.csv on their site listing intentional
// URL redirects. We fetch + parse + cache them; the monitor uses the
// list as an allowlist to suppress Slack alerts on expected redirects.
export interface WebsiteRedirectRulesTable {
  id: Generated<number>;
  website_id: string;
  old_url: string;
  new_url: string;
  fetched_at: AutoTimestamp;
}

export interface WebsiteRulesCsvStatusTable {
  /** PK = website_id. One status row per site. */
  website_id: string;
  /** Optional override. NULL = `<base_url>/rules.csv` is used. */
  rules_csv_url: string | null;
  last_attempted_at: Timestamp | null;
  /** 'ok' | 'not_found' | 'error' */
  last_status: string | null;
  last_error: string | null;
  rule_count: Generated<number>;
}

// ── exclusion_rules + exclusion_matches (migration 014) ───────────────
// User-defined patterns to exclude URLs from being monitored. See the
// migration file for the lifecycle. Driven by /dashboard/exclusion-list.
export interface ExclusionRulesTable {
  id: Generated<number>;
  /** SQL LIKE-style pattern matched against route path. */
  pattern: string;
  description: string | null;
  /** NULL = global rule applying to every site. */
  website_id: string | null;
  is_active: Generated<boolean>;
  created_by: string | null;
  created_at: AutoTimestamp;
}

export interface ExclusionMatchesTable {
  id: Generated<number>;
  rule_id: number;
  website_id: string;
  matched_url: string;
  matched_at: AutoTimestamp;
}

// ── site_redirects (migration 011) ───────────────────────────────────
// Audit log + work queue for cross-domain base_url redirects. See the
// migration file for the lifecycle. Two-observation auto-apply policy
// + manual force-apply from the UI; all transitions land here.
export type SiteRedirectState = "pending" | "applied" | "cleared";

export interface SiteRedirectsTable {
  id: Generated<number>;
  website_id: string;
  old_base_url: string;
  new_base_url: string;
  status_code: number;
  confirmation_count: Generated<number>;
  detected_at: AutoTimestamp;
  last_seen_at: Timestamp;
  state: Generated<SiteRedirectState>;
  resolved_at: Timestamp | null;
  applied_by: string | null;
}

// ── sitemap_diffs (migration 010) ────────────────────────────────────
// Append-only history of sitemap sync diffs, one row per (website,
// sync). Replaces the old fat-blob dbo.hwm_websites.sitemap_last_diff
// column. Single read pattern: latest diff for a given website, served
// by IX_sitemap_diffs_website_computed.
export interface SitemapDiffsTable {
  id: Generated<number>;
  website_id: string;
  computed_at: AutoTimestamp;
  diff_json: Json<SitemapDiff>;
}

// ── monitoring_logs ──────────────────────────────────────────────────
export interface MonitoringLogsTable {
  id: Generated<number>;
  route_id: string;
  // Denormalized in migration 019 — every per-site log query relies on
  // this column being populated for the (website_id, checked_at) index.
  website_id: string;
  status: "UP" | "DOWN";
  status_code: number | null;
  response_ms: number | null;
  error_message: string | null;
  // Migration 009 — set client-side at fetch start. Pairs with
  // checked_at (DB DEFAULT at INSERT commit) to derive DB write lag:
  //     db_lag_ms = checked_at − probe_started_at − response_ms
  probe_started_at: Timestamp | null;
  // Migration 009 — classified failure mode.
  // NULL on clean UP rows; non-null on DOWN rows and on UP rows that
  // matched a known false-positive pattern (e.g. soft_404, where a deep
  // link silently redirected to the homepage and returned 200).
  // One of: target | dns | tls | network | timeout | client | soft_404.
  error_source: ErrorSource | null;
  checked_at: AutoTimestamp;
}

export type ErrorSource =
  | "target"
  | "dns"
  | "tls"
  | "network"
  | "timeout"
  | "client"
  // status stays UP — the site is alive, but the requested deep link
  // silently redirected to the homepage (200 OK on /). The route is
  // broken even though the site isn't. Surfaced in dashboards as a
  // distinct bucket so it doesn't false-page anyone.
  | "soft_404";

// ── alerts ───────────────────────────────────────────────────────────
export interface AlertsTable {
  id: Generated<number>;
  route_id: string;
  type: "DOWN" | "RECOVERED";
  message: string | null;
  email_sent: Generated<boolean>;
  slack_notified_at: Timestamp | null;
  created_at: AutoTimestamp;
}

// ── cron_heartbeats ──────────────────────────────────────────────────
export interface CronHeartbeatsTable {
  name: string;
  last_seen_at: AutoTimestamp;
}

// ── seo_audits ───────────────────────────────────────────────────────
export interface SeoAuditsTable {
  id: Generated<string>;
  website_id: string;
  status: Generated<"running" | "done" | "failed">;
  pages_scanned: Generated<number>;
  score: number | null;
  summary: Json<Record<string, unknown>> | null;
  started_at: AutoTimestamp;
  finished_at: Timestamp | null;
  error_message: string | null;
  target_environment: Generated<"live" | "staging">;
  target_url: string | null;
}

// ── seo_issues ───────────────────────────────────────────────────────
export interface SeoIssuesTable {
  id: Generated<number>;
  audit_id: string;
  website_id: string;
  route_id: string | null;
  category: string;
  rule: string;
  severity: "fail" | "warn" | "info" | "manual" | "pass";
  title: string;
  detail: string | null;
  metadata: Json<SeoIssueMetadata> | null;
  created_at: AutoTimestamp;
}

export type SeoIssueMetadata = {
  current_value?: string | null;
  expected_value?: string | null;
  location?: string | null;
  evidence?: string | null;
  fix?: string | null;
  why?: string | null;
  reference_url?: string | null;
};

// ── users (NextAuth) ─────────────────────────────────────────────────
// Phase 2: app-managed user accounts. Replaces the implicit dependency
// on Supabase Auth's `auth.users` table.
//
// Password is stored as a bcrypt hash (cost factor 12+); plain-text
// passwords never hit the database. NextAuth's Credentials provider
// reads from this table on sign-in.
export interface UsersTable {
  id: Generated<string>;
  email: string;
  password_hash: string;
  name: string | null;
  // Optional admin flag — gates access to multi-user admin pages if
  // we add them later. Default false; flip via a SQL UPDATE.
  is_admin: Generated<boolean>;
  created_at: AutoTimestamp;
  updated_at: AutoTimestamp;
}

// ── compat_builds ────────────────────────────────────────────────────
export interface CompatBuildsTable {
  id: Generated<string>;
  website_id: string;
  user_id: string;
  target_url: string;
  status: Generated<"queued" | "running" | "completed" | "failed">;
  browsers: Json<CompatBrowserSpec[]>;
  screenshots: Json<CompatScreenshot[]>;
  error_message: string | null;
  started_at: AutoTimestamp;
  finished_at: Timestamp | null;
}

export type CompatBrowserSpec = {
  engine: "chromium" | "firefox" | "webkit";
  name: string;
  viewport: string;
  device?: string;
};

export type CompatScreenshot = {
  engine: "chromium" | "firefox" | "webkit";
  name: string;
  viewport: string;
  device?: string | null;
  storage_path?: string | null;
  error?: string | null;
  duration_ms?: number | null;
  console_errors?: number | null;
  console_error_samples?: string[] | null;
  network_failures?: number | null;
  network_failure_samples?: string[] | null;
  load_time_ms?: number | null;
};

// ── scheduled_jobs ───────────────────────────────────────────────────
// Singleton-style table keyed by `job_name` — backs /dashboard/scheduler.
// See db/migrations/004_scheduled_jobs.sql + 005_scheduler_minutes_and_sitemap.sql
// for the DDL evolution (interval_days → interval_minutes).
export type ScheduledJobName = "seo" | "sitemap";

// Union of every interval the table CHECK constraint allows. The UI
// exposes a per-job subset of these via SchedulerJobControls.
export type ScheduledJobInterval =
  | 5
  | 10
  | 15
  | 30
  | 45 // sub-hour
  | 60
  | 180
  | 360
  | 720
  | 1440 // hours → 1 day
  | 4320
  | 7200
  | 10080
  | 20160
  | 43200; // multi-day

export type ScheduledJobStatus = "ok" | "partial" | "failed";

export interface ScheduledJobsTable {
  job_name: ScheduledJobName;
  enabled: Generated<boolean>;
  interval_minutes: Generated<ScheduledJobInterval>;
  last_run_at: Timestamp | null;
  next_run_at: Timestamp | null;
  last_status: ScheduledJobStatus | null;
  last_summary: string | null;
  updated_at: AutoTimestamp;
}

// ── app_settings ─────────────────────────────────────────────────────
// Singleton-style key/value store for app-wide configuration that
// doesn't deserve a dedicated table. Currently used for:
//   * 'slack_webhook_url'  — global Slack incoming-webhook URL
// See db/migrations/006_app_settings.sql for the DDL.
export type AppSettingName = "slack_webhook_url";

export interface AppSettingsTable {
  name: AppSettingName;
  value: string | null;
  updated_at: AutoTimestamp;
}

// ── Top-level Database type ──────────────────────────────────────────
// This is the type Kysely takes as a generic — passing it everywhere
// gives us autocomplete and type-checking on every column reference.
export interface Database {
  hwm_websites: WebsitesTable;
  hwm_routes: RoutesTable;
  hwm_site_redirects: SiteRedirectsTable;
  hwm_sitemap_diffs: SitemapDiffsTable;
  hwm_exclusion_rules: ExclusionRulesTable;
  hwm_exclusion_matches: ExclusionMatchesTable;
  hwm_website_redirect_rules: WebsiteRedirectRulesTable;
  hwm_website_rules_csv_status: WebsiteRulesCsvStatusTable;
  hwm_monitoring_logs: MonitoringLogsTable;
  hwm_alerts: AlertsTable;
  hwm_cron_heartbeats: CronHeartbeatsTable;
  hwm_seo_audits: SeoAuditsTable;
  hwm_seo_issues: SeoIssuesTable;
  hwm_compat_builds: CompatBuildsTable;
  hwm_users: UsersTable;
  hwm_scheduled_jobs: ScheduledJobsTable;
  hwm_app_settings: AppSettingsTable;
}
