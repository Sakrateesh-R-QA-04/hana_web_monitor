export type CheckStatus = "UP" | "DOWN";
export type AlertType = "DOWN" | "RECOVERED";

/**
 * A single entry in the old-URL → new-URL redirect verification list. If
 * `expected` is given, the audit verifies the redirect actually lands there;
 * if omitted, the audit just verifies `old` returns a 301/308 to *somewhere*.
 */
export type RedirectMapEntry = {
  old: string;
  expected?: string | null;
};

export type Website = {
  id: string;
  user_id: string;
  name: string;
  base_url: string;
  /**
   * Optional staging URL. When set, SEO audits can target either the live
   * `base_url` or this staging URL. Uptime monitoring always targets routes
   * under `base_url`.
   */
  staging_url: string | null;
  interval_minutes: 1 | 5 | 10 | 15 | 30 | 60;
  /** Consecutive DOWN checks required before firing an alert. 1 = immediate. */
  alert_threshold: number;
  is_active: boolean;
  alert_email: string | null;
  sitemap_url: string | null;
  last_synced_at: string | null;
  /**
   * Old-URL redirect map for the `old-url-redirects` SEO rule. Empty array
   * (the default) disables the rule entirely for this site.
   */
  redirect_map: RedirectMapEntry[];
  /** Regex (as string) identifying category pages. Null → use code default. */
  category_url_pattern: string | null;
  /** Regex (as string) identifying product-link paths. Null → use code default. */
  product_url_pattern: string | null;
  /** Floor for category-product-count rule. Defaults to 12. */
  min_products_per_category: number;
  /** Daemon polls the sitemap on a schedule when true. */
  sitemap_auto_sync: boolean;
  /** How often the daemon should re-poll, 1–168h. */
  sitemap_sync_interval_hours: number;
  /** ETag from the last successful sitemap fetch — sent as If-None-Match. */
  sitemap_etag: string | null;
  /** Last-Modified from the last successful sitemap fetch. */
  sitemap_last_modified: string | null;
  /** Narrow counts-only summary of the last sync. Migration 010 moved
   *  the full URL arrays to dbo.sitemap_diffs; this column holds only
   *  the counts the UI ever cared about. `truncated` is 0|1 because
   *  it's emitted by SQL Server's FOR JSON and the writer matches. */
  sitemap_last_diff_summary: {
    at: string;
    added: number;
    deactivated: number;
    reactivated: number;
    total: number;
    truncated: 0 | 1;
  } | null;
  /** Last failure reason; null when the most recent run succeeded. */
  sitemap_last_error: string | null;
  /** "ok" | "unchanged" | "error" — outcome of the most recent run. */
  sitemap_last_status: "ok" | "unchanged" | "error" | null;
  created_at: string;
  updated_at: string;
};

export type SeoEnvironment = "live" | "staging";

// ─── Compatibility (Playwright cross-browser screenshots) ───────────────────

export type CompatBuildStatus = "queued" | "running" | "completed" | "failed";

export type CompatBrowserSpec = {
  /** Playwright engine: chromium | firefox | webkit. */
  engine: "chromium" | "firefox" | "webkit";
  /** Friendly display name shown in the UI. */
  name: string;
  /** Viewport "WIDTHxHEIGHT" (e.g. "1920x1080"). */
  viewport: string;
  /**
   * Optional device name from Playwright's device registry
   * (e.g. "iPhone 15", "Pixel 8"). When set, overrides viewport with the
   * device's mobile emulation profile.
   */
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
  /** Total JS console.error + pageerror events captured during the page load. */
  console_errors?: number | null;
  /** Up to 5 console / pageerror messages, truncated. */
  console_error_samples?: string[] | null;
  /** Number of HTTP responses ≥400 OR network requests that errored out. */
  network_failures?: number | null;
  /** Up to 5 failing requests (URL + status / error reason). */
  network_failure_samples?: string[] | null;
  /** loadEventEnd – navigationStart, in milliseconds. */
  load_time_ms?: number | null;
};

export type CompatBuild = {
  id: string;
  website_id: string;
  user_id: string;
  target_url: string;
  status: CompatBuildStatus;
  browsers: CompatBrowserSpec[];
  screenshots: CompatScreenshot[];
  error_message: string | null;
  started_at: string;
  finished_at: string | null;
};

export type CronHeartbeat = {
  name: string;
  last_seen_at: string;
};

export type SeoAuditStatus = "running" | "done" | "failed";
export type SeoSeverity = "fail" | "warn" | "info" | "manual" | "pass";

export type SeoAudit = {
  id: string;
  website_id: string;
  status: SeoAuditStatus;
  pages_scanned: number;
  score: number | null;
  summary: Record<string, unknown> | null;
  started_at: string;
  finished_at: string | null;
  error_message: string | null;
  /** Which environment this audit ran against. Defaults to "live". */
  target_environment: SeoEnvironment;
  /**
   * The URL actually audited (resolved at run time from `website.base_url`
   * or `website.staging_url`). Null on older rows from before this column
   * existed.
   */
  target_url: string | null;
};

/**
 * Structured, SEO-engineer-friendly context attached to each issue.
 * All fields are optional — older issues from before the metadata column
 * existed will just have `metadata === null`.
 */
export type SeoIssueMetadata = {
  /** What the page currently has (e.g. the offending title text, 72 chars). */
  current_value?: string | null;
  /** What a healthy value looks like (e.g. "30–70 characters"). */
  expected_value?: string | null;
  /** Where in the page — selector, element, or URL hint. */
  location?: string | null;
  /** Raw HTML / text snippet showing the problem in context. Truncated. */
  evidence?: string | null;
  /** Plain-English fix steps, specific to this finding. */
  fix?: string | null;
  /** Why this matters for SEO (ranking / indexation / CTR impact). */
  why?: string | null;
  /** Optional external reference (Google docs, Moz, web.dev). */
  reference_url?: string | null;
};

export type SeoIssue = {
  id: number;
  audit_id: string;
  website_id: string;
  route_id: string | null;
  category: string;
  rule: string;
  severity: SeoSeverity;
  title: string;
  detail: string | null;
  metadata: SeoIssueMetadata | null;
  created_at: string;
};

export type Route = {
  id: string;
  website_id: string;
  path: string;
  is_active: boolean;
  last_checked_at: string | null;
  last_status: CheckStatus | null;
  created_at: string;
};

export type MonitoringLog = {
  id: number;
  route_id: string;
  /**
   * Denormalized in migration 019. Always equals the `website_id` of
   * `route_id`'s parent route — kept here so per-site queries can hit a
   * direct (website_id, checked_at DESC) index without joining routes.
   * Auto-populated by the monitor service on insert.
   */
  website_id: string;
  status: CheckStatus;
  status_code: number | null;
  response_ms: number | null;
  error_message: string | null;
  /** Migration 009 — Node clock at fetch start. NULL on legacy rows. */
  probe_started_at: string | null;
  /** Migration 009 — classified failure mode. NULL on clean UP rows. */
  error_source:
    | "target"
    | "dns"
    | "tls"
    | "network"
    | "timeout"
    | "client"
    | "soft_404"
    | null;
  checked_at: string;
};

export type Alert = {
  id: number;
  route_id: string;
  type: AlertType;
  message: string | null;
  email_sent: boolean;
  /**
   * Set when the long-down notifier has already forwarded this DOWN alert
   * to Slack. Null on RECOVERED alerts (we only Slack the down side for
   * now) and on DOWN alerts that haven't yet crossed the 30-minute
   * threshold.
   */
  slack_notified_at: string | null;
  created_at: string;
};

export type RouteUptimeStats = {
  route_id: string;
  website_id: string;
  user_id: string;
  uptime_24h: number;
  avg_response_ms_24h: number;
  checks_24h: number;
  /**
   * Raw count of UP checks in the past 24h. Added in migration 012 so
   * the website-level view can compute weighted uptime from per-route
   * counts instead of averaging percentages. Most callers don't need it.
   */
  up_checks_24h: number;
};

export type WebsiteUptimeStats = {
  website_id: string;
  user_id: string;
  uptime_24h: number;
  avg_response_ms_24h: number;
  checks_24h: number;
  route_count: number;
  routes_down: number;
};

type WebsiteInsert = {
  user_id: string;
  name: string;
  base_url: string;
  staging_url?: string | null;
  interval_minutes?: 1 | 5 | 10 | 15 | 30 | 60;
  alert_threshold?: number;
  is_active?: boolean;
  alert_email?: string | null;
  sitemap_url?: string | null;
  redirect_map?: RedirectMapEntry[];
  category_url_pattern?: string | null;
  product_url_pattern?: string | null;
  min_products_per_category?: number;
};

type WebsiteUpdate = {
  name?: string;
  base_url?: string;
  staging_url?: string | null;
  interval_minutes?: 1 | 5 | 10 | 15 | 30 | 60;
  alert_threshold?: number;
  is_active?: boolean;
  alert_email?: string | null;
  sitemap_url?: string | null;
  last_synced_at?: string | null;
  redirect_map?: RedirectMapEntry[];
  category_url_pattern?: string | null;
  product_url_pattern?: string | null;
  min_products_per_category?: number;
  sitemap_auto_sync?: boolean;
  sitemap_sync_interval_hours?: number;
  sitemap_etag?: string | null;
  sitemap_last_modified?: string | null;
  sitemap_last_diff_summary?: Website["sitemap_last_diff_summary"];
  sitemap_last_error?: string | null;
  sitemap_last_status?: "ok" | "unchanged" | "error" | null;
};

type RouteInsert = {
  website_id: string;
  path: string;
  is_active?: boolean;
  last_checked_at?: string | null;
  last_status?: CheckStatus | null;
};

type RouteUpdate = {
  path?: string;
  is_active?: boolean;
  last_checked_at?: string | null;
  last_status?: CheckStatus | null;
};

type MonitoringLogInsert = {
  route_id: string;
  /** Required in migration 019; the monitor service auto-populates it. */
  website_id: string;
  status: CheckStatus;
  status_code?: number | null;
  response_ms?: number | null;
  error_message?: string | null;
  checked_at?: string;
};

type MonitoringLogUpdate = Partial<MonitoringLogInsert>;

type AlertInsert = {
  route_id: string;
  type: AlertType;
  message?: string | null;
  email_sent?: boolean;
  slack_notified_at?: string | null;
};

type AlertUpdate = Partial<AlertInsert>;

type Relationship = {
  foreignKeyName: string;
  columns: string[];
  isOneToOne?: boolean;
  referencedRelation: string;
  referencedColumns: string[];
};

export type Database = {
  __InternalSupabase: { PostgrestVersion: "12" };
  public: {
    Tables: {
      websites: {
        Row: Website;
        Insert: WebsiteInsert;
        Update: WebsiteUpdate;
        Relationships: Relationship[];
      };
      routes: {
        Row: Route;
        Insert: RouteInsert;
        Update: RouteUpdate;
        Relationships: Relationship[];
      };
      monitoring_logs: {
        Row: MonitoringLog;
        Insert: MonitoringLogInsert;
        Update: MonitoringLogUpdate;
        Relationships: Relationship[];
      };
      alerts: {
        Row: Alert;
        Insert: AlertInsert;
        Update: AlertUpdate;
        Relationships: Relationship[];
      };
      cron_heartbeats: {
        Row: CronHeartbeat;
        Insert: CronHeartbeat;
        Update: Partial<CronHeartbeat>;
        Relationships: Relationship[];
      };
      seo_audits: {
        Row: SeoAudit;
        Insert: {
          id?: string;
          website_id: string;
          status?: SeoAuditStatus;
          pages_scanned?: number;
          score?: number | null;
          summary?: Record<string, unknown> | null;
          started_at?: string;
          finished_at?: string | null;
          error_message?: string | null;
          target_environment?: SeoEnvironment;
          target_url?: string | null;
        };
        Update: Partial<Omit<SeoAudit, "id">>;
        Relationships: Relationship[];
      };
      seo_issues: {
        Row: SeoIssue;
        Insert: {
          audit_id: string;
          website_id: string;
          route_id?: string | null;
          category: string;
          rule: string;
          severity: SeoSeverity;
          title: string;
          detail?: string | null;
          metadata?: SeoIssueMetadata | null;
          created_at?: string;
        };
        Update: Partial<Omit<SeoIssue, "id">>;
        Relationships: Relationship[];
      };
      compat_builds: {
        Row: CompatBuild;
        Insert: {
          id?: string;
          website_id: string;
          user_id: string;
          target_url: string;
          status?: CompatBuildStatus;
          browsers: CompatBrowserSpec[];
          screenshots?: CompatScreenshot[];
          error_message?: string | null;
          started_at?: string;
          finished_at?: string | null;
        };
        Update: Partial<Omit<CompatBuild, "id">>;
        Relationships: Relationship[];
      };
    };
    Views: {
      route_uptime_stats: {
        Row: RouteUptimeStats;
        Relationships: Relationship[];
      };
      website_uptime_stats: {
        Row: WebsiteUptimeStats;
        Relationships: Relationship[];
      };
    };
    Functions: {
      logs_for_website: {
        Args: { p_website_id: string; p_limit?: number; p_hours?: number };
        Returns: MonitoringLog[];
      };
      alerts_for_website: {
        Args: { p_website_id: string; p_limit?: number };
        Returns: Alert[];
      };
      hourly_uptime_for_website: {
        Args: { p_website_id: string };
        Returns: Array<{
          hour_start: string;
          up_count: number;
          down_count: number;
          avg_response_ms: number;
        }>;
      };
      route_stats_for_website: {
        Args: { p_website_id: string };
        Returns: RouteUptimeStats[];
      };
      latest_check_by_website: {
        Args: Record<string, never>;
        Returns: Array<{
          website_id: string;
          last_checked_at: string;
        }>;
      };
      routes_down_by_website: {
        Args: Record<string, never>;
        Returns: Array<{
          website_id: string;
          routes_down: number;
        }>;
      };
    };
  };
};
