/**
 * Map a monitoring_logs row to a human-readable diagnosis with
 * possible causes + suggested fixes. Pure function, no I/O — easy to
 * test and easy to invoke from any client component.
 *
 * The matrix follows the probe instrumentation in
 * services/monitor.supabase.ts::pingUrl / classifyProbeError, which
 * tags every DOWN row with one of:
 *   target | dns | tls | network | timeout | client
 * plus the literal HTTP status_code when available, plus the special
 * `soft_404` tag from services/monitor.mssql.ts::isHomepageRedirect.
 *
 * The function returns null for clean UP rows — nothing to diagnose
 * there.
 */

export type LogDiagnosis = {
  /** One-line headline, e.g. "HTTP 502 — bad gateway". */
  title: string;
  /** Plain-language description of what the failure actually means. */
  whatItMeans: string;
  /** Common causes, ordered most-likely first. */
  possibleIssues: string[];
  /** Concrete actions a triager can take. */
  suggestedFixes: string[];
  severity: "critical" | "warning" | "info";
};

interface LogInput {
  status: "UP" | "DOWN" | string;
  status_code: number | null;
  error_message: string | null;
  error_source: string | null;
  response_ms?: number | null;
}

export function diagnoseLog(log: LogInput): LogDiagnosis | null {
  // Only diagnose DOWN logs and the soft-404 UP case.
  if (log.status !== "DOWN" && log.error_source !== "soft_404") return null;

  // If the row doesn't carry error_source (legacy rows OR rows from
  // service paths that haven't been updated to select the new column),
  // infer it from status_code + error_message so the diagnosis is
  // still useful on the website detail page.
  const code = log.status_code;
  const msg = log.error_message ?? "";
  let src = log.error_source ?? null;
  if (!src) {
    if (code != null && code >= 400 && code <= 599) src = "target";
    else if (/^Timeout after|AbortError/i.test(msg)) src = "timeout";
    else if (/ENOTFOUND|EAI_AGAIN/i.test(msg)) src = "dns";
    else if (/CERT|self-signed|UNABLE_TO_VERIFY|SSL|TLS/i.test(msg)) src = "tls";
    else if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|EHOSTUNREACH|fetch failed/i.test(msg)) {
      src = "network";
    }
  }

  // ── Soft-404: UP at HTTP layer but route bounces to homepage ───────
  if (src === "soft_404") {
    return {
      title: "Soft 404 — broken deep link on a live site",
      whatItMeans:
        "The site is up and reachable, but this specific URL silently redirects visitors to the homepage. The route doesn't exist in the site's content anymore — only its entry in sitemap.xml remains.",
      possibleIssues: [
        "The product/category page was deleted in the CMS but never removed from the sitemap",
        "The publisher's CMS template returns a homepage redirect for unknown URLs instead of a clean 404",
        "A bulk import added URLs that were never actually published",
      ],
      suggestedFixes: [
        "Ask the publisher to clean up sitemap.xml — remove entries that point to deleted pages",
        "Wait for the next sitemap sync — if the URL is gone upstream, the daemon will deactivate the route automatically",
        "No action required if you've accepted this as normal behaviour — soft_404 doesn't fire alerts",
      ],
      severity: "info",
    };
  }

  // ── Target HTTP errors (4xx / 5xx) ─────────────────────────────────
  if (src === "target" && code != null) {
    if (code === 404) {
      return {
        title: "HTTP 404 — page not found",
        whatItMeans:
          "The publisher's server returned 'Not Found' for this URL. The page doesn't exist at this path.",
        possibleIssues: [
          "The page was deleted, renamed, or moved without setting up a 301 redirect",
          "sitemap.xml still lists the old URL after a CMS reorganization",
          "A URL template produced a path the CMS routes table doesn't actually serve",
          "Bulk-import added URLs that were never published",
        ],
        suggestedFixes: [
          "Ask the publisher to either restore the URL or remove it from sitemap.xml",
          "If permanent, mark the route is_active=false to silence further alerts",
          "Wait for the next sitemap sync — the daemon will deactivate the route if it disappears from sitemap.xml",
        ],
        severity: "warning",
      };
    }
    if (code === 403) {
      return {
        title: "HTTP 403 — forbidden",
        whatItMeans:
          "The server refused to serve this URL. The page exists but access was denied.",
        possibleIssues: [
          "Bot detection / WAF (Cloudflare, Akamai) is blocking the 'MonitoringSystemBot' user agent",
          "The URL requires authentication or a session cookie",
          "Geo-blocking — the site only serves visitors in certain regions",
          "IP allowlist restrictions",
        ],
        suggestedFixes: [
          "Ask the publisher to allowlist our user-agent or IP in their WAF rules",
          "If the URL really is restricted, mark it is_active=false or remove it from the sitemap",
        ],
        severity: "warning",
      };
    }
    if (code === 401) {
      return {
        title: "HTTP 401 — unauthorized",
        whatItMeans:
          "The URL requires authentication, which our monitor doesn't provide.",
        possibleIssues: [
          "The URL is behind a login and shouldn't have been in the public sitemap",
        ],
        suggestedFixes: [
          "Remove the URL from sitemap.xml or mark the route is_active=false",
        ],
        severity: "warning",
      };
    }
    if (code === 410) {
      return {
        title: "HTTP 410 — gone",
        whatItMeans:
          "The publisher is explicitly stating this URL has been permanently removed.",
        possibleIssues: [
          "The content was retired (intentional), but the URL still lingers in the sitemap",
        ],
        suggestedFixes: [
          "Remove from sitemap.xml — the next daemon sync will deactivate the route",
          "If you don't control the publisher, mark route is_active=false manually",
        ],
        severity: "warning",
      };
    }
    if (code === 429) {
      return {
        title: "HTTP 429 — too many requests (rate-limited)",
        whatItMeans:
          "The server is rate-limiting our probes. We're hitting it too aggressively.",
        possibleIssues: [
          "The site's rate limiter treats our monitor as bot-like traffic",
          "Our probe cadence (driven by interval_minutes) is too tight for this site",
        ],
        suggestedFixes: [
          "Raise this site's interval_minutes to space probes further apart",
          "Ask the publisher to allowlist our user-agent so it bypasses rate limiting",
          "Lower MONITOR_GLOBAL_CONCURRENCY if many sites are flapping with 429",
        ],
        severity: "warning",
      };
    }
    if (code >= 400 && code < 500) {
      return {
        title: `HTTP ${code} — client-side error`,
        whatItMeans:
          "The server responded with a 4xx code — request malformed or refused.",
        possibleIssues: [
          "The URL contains characters the publisher's router doesn't handle",
          "Missing path segment or template variable (e.g. double-slash like /categories//15426)",
          "Server-side validation rejected the request",
        ],
        suggestedFixes: [
          "Inspect the URL for typos or malformed segments",
          "Ask the publisher to investigate the route",
        ],
        severity: "warning",
      };
    }
    if (code === 500) {
      return {
        title: "HTTP 500 — internal server error",
        whatItMeans:
          "The publisher's web application threw an unhandled exception while rendering this URL.",
        possibleIssues: [
          "A bug in the publisher's code path for this URL",
          "Database connection lost or a query failed",
          "A third-party service the publisher depends on is down",
          "Recently deployed code broke the route",
        ],
        suggestedFixes: [
          "Ask the publisher to check their application logs for the stack trace",
          "Roll back the most recent deploy if the issue is new",
          "If it persists, flag the route for the publisher's on-call",
        ],
        severity: "critical",
      };
    }
    if (code === 502) {
      return {
        title: "HTTP 502 — bad gateway",
        whatItMeans:
          "The reverse proxy (nginx, Cloudflare, etc.) couldn't get a valid response from the publisher's origin server.",
        possibleIssues: [
          "The origin web server is down or crashed",
          "Reverse proxy is misconfigured (pointing at the wrong upstream)",
          "Origin is processing requests too slowly and the proxy gave up",
        ],
        suggestedFixes: [
          "Ask the publisher to check their origin server status",
          "Check if the publisher's hosting provider has an ongoing incident",
        ],
        severity: "critical",
      };
    }
    if (code === 503) {
      return {
        title: "HTTP 503 — service unavailable",
        whatItMeans:
          "The publisher isn't currently serving requests — either overloaded or in scheduled maintenance.",
        possibleIssues: [
          "Maintenance window in progress",
          "Server overloaded under traffic spike",
          "Auto-scaling lag during a deploy",
        ],
        suggestedFixes: [
          "If transient, the next probe will reveal recovery",
          "If sustained, ask the publisher to investigate capacity / scaling",
        ],
        severity: "critical",
      };
    }
    if (code === 504) {
      return {
        title: "HTTP 504 — gateway timeout",
        whatItMeans:
          "The publisher's reverse proxy gave up waiting for its origin to respond.",
        possibleIssues: [
          "Origin server hung on the request",
          "Database query backing this page is too slow",
          "Origin is overloaded",
        ],
        suggestedFixes: [
          "Ask the publisher to investigate slow queries / unresponsive backends",
          "Check if this URL is heavier than typical (large queries, expensive renders)",
        ],
        severity: "critical",
      };
    }
    if (code >= 500) {
      return {
        title: `HTTP ${code} — server-side error`,
        whatItMeans: "The publisher's server returned a 5xx error.",
        possibleIssues: ["Server-side problem on the publisher infrastructure"],
        suggestedFixes: ["Ask the publisher to investigate"],
        severity: "critical",
      };
    }
  }

  // ── Timeout (AbortController fired) ────────────────────────────────
  if (src === "timeout") {
    return {
      title: "Timeout — server too slow to respond",
      whatItMeans:
        "We aborted the request because the server didn't respond within the timeout (15s for healthy routes, 10s for routes already in DOWN state).",
      possibleIssues: [
        "The site is genuinely slow (heavy backend, slow DB, unoptimized rendering)",
        "The site is overloaded right now (traffic spike, DDoS)",
        "Server up but a downstream API call is hanging",
        "Single bad probe — even healthy sites occasionally time out",
      ],
      suggestedFixes: [
        "Check the site in a browser — is it slow there too?",
        "If it legitimately takes >10s, raise MONITOR_TIMEOUT_DOWN_MS so rechecks have more headroom",
        "Ask the publisher about backend performance / capacity",
      ],
      severity: "warning",
    };
  }

  // ── DNS errors ─────────────────────────────────────────────────────
  if (src === "dns") {
    const isEaiAgain = /EAI_AGAIN/i.test(log.error_message ?? "");
    if (isEaiAgain) {
      return {
        title: "DNS — temporary lookup failure (EAI_AGAIN)",
        whatItMeans:
          "The DNS resolver couldn't reach a nameserver. Almost always a transient infrastructure-side issue.",
        possibleIssues: [
          "Monitor host's DNS resolver is flaky right now",
          "Upstream DNS providers are having an incident",
          "Network congestion between us and the resolver",
        ],
        suggestedFixes: [
          "Usually self-heals on the next probe — wait one cycle",
          "If persistent across many sites, restart the daemon or check the host's DNS config",
        ],
        severity: "warning",
      };
    }
    return {
      title: "DNS — domain does not resolve (ENOTFOUND)",
      whatItMeans:
        "The DNS lookup for this hostname returned no records. A browser would show 'This site can't be reached'.",
      possibleIssues: [
        "Domain registration has expired",
        "DNS records were deleted or never set up",
        "Typo in our base_url",
        "Recent DNS change is still propagating",
      ],
      suggestedFixes: [
        "Check the domain's WHOIS — is it still registered?",
        "Run `nslookup <host>` from your machine — if it also fails, the issue is upstream",
        "Verify our website.base_url has the correct hostname",
        "Wait 24-48h for DNS propagation if records were recently changed",
      ],
      severity: "critical",
    };
  }

  // ── TLS / cert failure ─────────────────────────────────────────────
  if (src === "tls") {
    return {
      title: "TLS — certificate or handshake failure",
      whatItMeans:
        "The HTTPS connection couldn't be established. Browsers would show 'Your connection is not private'.",
      possibleIssues: [
        "TLS certificate has expired",
        "Hostname mismatch (cert was issued for a different domain)",
        "Self-signed certificate without proper trust chain",
        "Old server with incompatible cipher suites",
      ],
      suggestedFixes: [
        "Run `openssl s_client -connect host:443` to see the exact TLS error",
        "Ask the publisher to renew their certificate (Let's Encrypt is free + automated)",
        "Check the certificate expiry at https://www.ssllabs.com",
      ],
      severity: "critical",
    };
  }

  // ── Network / TCP errors ───────────────────────────────────────────
  if (src === "network") {
    const msg = log.error_message ?? "";
    if (/ECONNREFUSED/i.test(msg)) {
      return {
        title: "Network — connection refused",
        whatItMeans:
          "The host is reachable but actively refused our TCP connection. Nothing is listening on the expected port.",
        possibleIssues: [
          "Web server (nginx, Apache, etc.) is stopped",
          "Firewall is blocking traffic to the port",
          "Site has moved to a different port",
        ],
        suggestedFixes: [
          "Ask the publisher to verify their web server is running",
          "Check if the site is meant to be on a non-standard port",
        ],
        severity: "critical",
      };
    }
    if (/ECONNRESET/i.test(msg)) {
      return {
        title: "Network — connection reset by peer",
        whatItMeans:
          "The remote side forcibly closed the connection mid-request. Often a transient symptom.",
        possibleIssues: [
          "Web server crashed mid-response",
          "Firewall or WAF blackholed the connection",
          "Network jitter or packet loss",
          "Server overloaded and dropping connections",
        ],
        suggestedFixes: [
          "If transient, the next probe will likely succeed",
          "If persistent, ask the publisher to check their server stability",
        ],
        severity: "warning",
      };
    }
    return {
      title: "Network — request failed at TCP layer",
      whatItMeans:
        "The connection was attempted but failed before HTTP could complete. The raw error message at the bottom shows the underlying code (e.g. EHOSTUNREACH, EPIPE).",
      possibleIssues: [
        "Server unreachable or down",
        "Routing / firewall issue between us and the target",
        "Connection dropped mid-handshake",
      ],
      suggestedFixes: [
        "Inspect the raw error_message below for the specific code",
        "Try reaching the site from another network to rule out our outbound path",
      ],
      severity: "critical",
    };
  }

  // ── Client (bug in our probe code) ─────────────────────────────────
  if (src === "client") {
    return {
      title: "Client — unexpected probe error",
      whatItMeans:
        "Our probe threw an error that doesn't match any of the known network/HTTP categories. Most likely a bug in the monitor code.",
      possibleIssues: [
        "Malformed URL we constructed (double slashes, missing protocol)",
        "A Node.js fetch implementation edge case",
        "Locale or character-encoding issue with the URL",
      ],
      suggestedFixes: [
        "Check next-dev.log for a stack trace around this probe",
        "Verify the URL is well-formed: route_path joined to base_url",
      ],
      severity: "warning",
    };
  }

  // ── Fallback: DOWN with no useful classification ───────────────────
  return {
    title: "Route is DOWN",
    whatItMeans:
      "The probe couldn't determine a clear failure category. Inspect the raw error_message below.",
    possibleIssues: ["Cause unknown from probe data alone"],
    suggestedFixes: [
      "Try the URL in your browser to compare behaviour",
      "Look at the surrounding logs for patterns",
    ],
    severity: "warning",
  };
}
