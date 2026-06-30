/**
 * SEO audit runner.
 *
 * Implements the checklist from the product SEO spreadsheet:
 *   https://docs.google.com/spreadsheets/d/1ix-7YZgr14Kb1EFPXRglJ5O92PZPe_mem3yigxJZIRM
 *
 * Checks split into:
 *   - Site-level (robots.txt, sitemap.xml, HTTPS, 404 page, www-vs-apex)
 *   - Per-route HTML checks (title, meta description, H1, canonical, OG,
 *     Twitter cards, images-alt, meta refresh, meta robots, structured data,
 *     URL hygiene)
 *   - Cross-route (title / description duplicates, internal broken links)
 *   - Manual-only items surfaced for human review (page speed, browser
 *     compatibility, spelling, anchor-text quality, etc.)
 */
import * as cheerio from "cheerio";
import type {
  Route,
  SeoEnvironment,
  SeoIssue,
  SeoIssueMetadata,
  SeoSeverity,
  Website,
} from "@/types/database";
import { runAdvancedChecks } from "@/services/seoAdvanced";
import { runDnsChecks } from "@/services/seoDns";
import { runRedirectChecks } from "@/services/seoRedirects";
import { guideForRule } from "@/services/seoRuleCatalog";
import { inspectImageBatch } from "@/services/imageQuality";
import { getWhoisInfo, isHanaOwned } from "@/services/whoisCheck";
// Backend-aware data access — routed via USE_MSSQL.
import {
  createSeoAudit,
  insertSeoIssues,
  markSeoAuditDone,
  markSeoAuditFailed,
  getLatestAudit as _getLatestAudit,
  listRecentAudits as _listRecentAudits,
  getAuditById as _getAuditById,
  getIssuesForAudit as _getIssuesForAudit,
} from "@/services/seoData";

/** Defaults for the per-website Go-Live category-count config. */
const DEFAULT_CATEGORY_URL_PATTERN = "(category|collection|occasions|shop-by|flowers-for)";
const DEFAULT_PRODUCT_URL_PATTERN = "(product|/p/)";
const DEFAULT_MIN_PRODUCTS_PER_CATEGORY = 12;

/**
 * Compile a regex from a website config field, falling back to the default
 * when the string is empty/null/invalid.
 */
function compileRegex(raw: string | null | undefined, fallback: string): RegExp {
  const src = raw && raw.trim().length > 0 ? raw : fallback;
  try {
    return new RegExp(src, "i");
  } catch {
    return new RegExp(fallback, "i");
  }
}

type IssueInput = {
  audit_id: string;
  website_id: string;
  route_id: string | null;
  category: string;
  rule: string;
  severity: SeoSeverity;
  title: string;
  detail: string | null;
  metadata: SeoIssueMetadata | null;
};

/**
 * When an audit runs against staging, some rules that would be fails on a
 * production site are *expected* and therefore downgraded. Everything still
 * shows up in the report — we just avoid training the team to ignore a
 * permanent red bar of staging-only fails.
 *
 * Any rule not listed here runs with its normal severity.
 */
const STAGING_SEVERITY_OVERRIDES: Record<string, SeoSeverity> = {
  "meta-noindex": "pass",          // staging SHOULD have noindex
  "robots-disallow-all": "pass",   // staging SHOULD block crawlers
  "sitemap-present": "info",       // staging often has no sitemap
  "sitemap-in-robots": "info",
  "https": "info",                 // internal http staging is fine
  "custom-404": "info",
  "http-redirect": "info",         // staging often runs http-only or skips the redirect
  "www-both-reachable": "info",    // staging usually has only one hostname (staging.example.com)
};

const PAGE_FETCH_TIMEOUT_MS = 15_000;
const MAX_PAGES_PER_AUDIT = 50; // cap to keep audits bounded
// Parallel route fetches per audit. Lowered from 8 to 4 to give the
// uptime monitor's per-site workers enough Node-event-loop headroom
// during the daily SEO sweep — at 8, the burst of HTTP fetches was
// pushing monitor's writes behind locked transactions. Tunable via
// SEO_AUDIT_CONCURRENCY so we can dial it back up on a calmer host.
const CONCURRENCY = Math.max(
  1,
  Number(process.env.SEO_AUDIT_CONCURRENCY) || 4
);

// ---------- helpers ---------------------------------------------------------

async function fetchWithTimeout(url: string, init?: RequestInit) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PAGE_FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      redirect: "follow",
      cache: "no-store",
      headers: {
        "user-agent": "MonitoringSystemBot/1.0 (+SEO audit)",
        ...(init?.headers ?? {}),
      },
    });
  } finally {
    clearTimeout(timeout);
  }
}

function fullUrl(base: string, path: string) {
  try {
    return new URL(path, base).toString();
  } catch {
    return base.replace(/\/+$/, "") + (path.startsWith("/") ? path : `/${path}`);
  }
}

/**
 * Merge issue-specific metadata with the static rule catalog.
 *
 * Emitters supply `current_value`, `location`, `evidence`, `expected_value`
 * (whatever they know about the specific page). The catalog provides the
 * plain-English `fix`, `why`, and `reference_url` for the rule. Emitters can
 * override any catalog field by passing it through `metadata`.
 */
/**
 * Context threaded through every check. Includes environment so buildIssue
 * can apply staging overrides without each emitter having to know about them.
 */
type IssueBase = Pick<IssueInput, "audit_id" | "website_id" | "route_id"> & {
  env?: SeoEnvironment;
};

function buildIssue(
  base: IssueBase,
  fields: Omit<IssueInput, "audit_id" | "website_id" | "route_id" | "metadata"> & {
    metadata?: SeoIssueMetadata | null;
  }
): IssueInput {
  const guide = guideForRule(fields.rule);
  const perIssue = fields.metadata ?? {};
  // Only build a metadata object if there's real content to attach — keeps
  // pass/info rows lean, and leaves metadata=null for rules that have no
  // catalog entry AND no per-issue context.
  const merged: SeoIssueMetadata = {
    current_value: perIssue.current_value ?? null,
    expected_value: perIssue.expected_value ?? guide.expected ?? null,
    location: perIssue.location ?? guide.where ?? null,
    evidence: perIssue.evidence ?? null,
    fix: perIssue.fix ?? guide.fix ?? null,
    why: perIssue.why ?? guide.why ?? null,
    reference_url: perIssue.reference_url ?? guide.reference_url ?? null,
  };
  const hasAnyContent =
    merged.current_value ||
    merged.expected_value ||
    merged.location ||
    merged.evidence ||
    merged.fix ||
    merged.why ||
    merged.reference_url;

  // Apply staging severity override if applicable. Environment is stripped
  // out of the persisted row — it lives on seo_audits.target_environment.
  const { env, audit_id, website_id, route_id } = base;
  const severity =
    env === "staging"
      ? STAGING_SEVERITY_OVERRIDES[fields.rule] ?? fields.severity
      : fields.severity;

  return {
    audit_id,
    website_id,
    route_id,
    category: fields.category,
    rule: fields.rule,
    severity,
    title: fields.title,
    detail: fields.detail,
    metadata: hasAnyContent ? merged : null,
  };
}

/** Short, safe HTML snippet for the "evidence" field (truncates to 240 chars). */
function snippet(s: string | null | undefined, max = 240): string | null {
  if (!s) return null;
  const clean = s.replace(/\s+/g, " ").trim();
  return clean.length > max ? clean.slice(0, max - 1) + "…" : clean;
}

/**
 * Mask a payment-processor key for safe display in the audit metadata.
 * Keeps the prefix (so the engineer can see whether it's pk_live, pk_test,
 * sandbox_, etc.) and the last 4 chars; replaces the body with dots.
 *
 *   pk_live_51HxxxxAAAA  →  pk_live_••••••AAAA
 */
function maskKey(raw: string): string {
  // Find the prefix up to and including the first underscore or hyphen run.
  const m = raw.match(/^([A-Za-z]+(?:_[a-z]+)*[_-])(.+)$/);
  if (!m) return raw.length > 12 ? raw.slice(0, 4) + "…" + raw.slice(-4) : raw;
  const [, prefix, body] = m;
  if (body.length <= 4) return prefix + body;
  return `${prefix}${"•".repeat(Math.min(8, body.length - 4))}${body.slice(-4)}`;
}

/**
 * Known CDN hostnames we recognise for the `cdn-images` check. Each entry is
 * tested with either `host === needle` or `host.endsWith("." + needle)` so we
 * match subdomains (e.g. `myshop.cdn.shopify.com`) without accidentally
 * matching unrelated hosts.
 */
const CDN_HOST_SUFFIXES = [
  "cloudinary.com",
  "cloudfront.net",
  "imgix.net",
  "imgix.com",
  "fastly.net",
  "fastlylb.net",
  "akamaihd.net",
  "akamaized.net",
  "edgesuite.net",
  "azureedge.net",
  "googleusercontent.com",
  "ggpht.com",
  "gstatic.com",
  "amazonaws.com", // S3, sloppy-but-common for static hosting
  "cdn.shopify.com",
  "bunnycdn.com",
  "b-cdn.net",
  "kxcdn.com", // KeyCDN
];

function isCdnHost(host: string): boolean {
  const h = host.toLowerCase();
  return CDN_HOST_SUFFIXES.some((suf) => h === suf || h.endsWith("." + suf));
}

// ---------- site-level checks ----------------------------------------------

async function runSiteLevelChecks(
  website: Website,
  auditId: string,
  env: SeoEnvironment = "live"
): Promise<IssueInput[]> {
  const out: IssueInput[] = [];
  const common: IssueBase = {
    audit_id: auditId,
    website_id: website.id,
    route_id: null,
    env,
  };
  const base = website.base_url.replace(/\/+$/, "");

  // HTTPS
  out.push(
    buildIssue(common, {
      category: "Security",
      rule: "https",
      severity: base.startsWith("https://") ? "pass" : "fail",
      title: base.startsWith("https://")
        ? "Base URL uses HTTPS"
        : "Base URL is not HTTPS",
      detail: base,
    })
  );

  // robots.txt
  try {
    const robotsUrl = `${base}/robots.txt`;
    const res = await fetchWithTimeout(robotsUrl);
    const ok = res.ok;
    const body = ok ? await res.text() : "";
    out.push(
      buildIssue(common, {
        category: "Accessibility/Findability",
        rule: "robots-txt",
        severity: ok ? "pass" : "fail",
        title: ok ? "robots.txt is reachable" : "robots.txt is missing",
        detail: `${robotsUrl} → HTTP ${res.status}`,
      })
    );

    // Sitemap referenced in robots.txt
    if (ok) {
      const hasSitemapDirective = /^\s*sitemap\s*:/im.test(body);
      out.push(
        buildIssue(common, {
          category: "XML Sitemaps",
          rule: "sitemap-in-robots",
          severity: hasSitemapDirective ? "pass" : "warn",
          title: hasSitemapDirective
            ? "Sitemap referenced in robots.txt"
            : "robots.txt doesn't list a sitemap",
          detail: hasSitemapDirective
            ? null
            : "Add `Sitemap: https://…/sitemap.xml` to robots.txt so crawlers find it fast.",
        })
      );

      // Disallow: /  is a hard-block
      if (/^\s*disallow\s*:\s*\/\s*$/im.test(body)) {
        out.push(
          buildIssue(common, {
            category: "Accessibility/Findability",
            rule: "robots-disallow-all",
            severity: "fail",
            title: "robots.txt blocks the entire site",
            detail: "`Disallow: /` rule found — search engines are fully blocked.",
          })
        );
      }
    }
  } catch (e: any) {
    out.push(
      buildIssue(common, {
        category: "Accessibility/Findability",
        rule: "robots-txt",
        severity: "fail",
        title: "Failed to fetch robots.txt",
        detail: e?.message ?? "unknown error",
      })
    );
  }

  // sitemap.xml
  try {
    const sitemapUrl = website.sitemap_url ?? `${base}/sitemap.xml`;
    const res = await fetchWithTimeout(sitemapUrl);
    out.push(
      buildIssue(common, {
        category: "XML Sitemaps",
        rule: "sitemap-present",
        severity: res.ok ? "pass" : "fail",
        title: res.ok ? "XML sitemap is reachable" : "XML sitemap is missing",
        detail: `${sitemapUrl} → HTTP ${res.status}`,
      })
    );
  } catch (e: any) {
    out.push(
      buildIssue(common, {
        category: "XML Sitemaps",
        rule: "sitemap-present",
        severity: "fail",
        title: "Failed to fetch sitemap",
        detail: e?.message ?? "unknown error",
      })
    );
  }

  // 404 page
  try {
    const notFoundUrl = `${base}/__seo_nonexistent_${Date.now()}__`;
    const res = await fetchWithTimeout(notFoundUrl);
    const is404 = res.status === 404;
    out.push(
      buildIssue(common, {
        category: "Technical",
        rule: "custom-404",
        severity: is404 ? "pass" : "warn",
        title: is404
          ? "Unknown URLs return HTTP 404"
          : `Unknown URL returned HTTP ${res.status} (expected 404)`,
        detail: notFoundUrl,
      })
    );
  } catch {
    /* silent — pages returning nothing is covered by uptime monitor */
  }

  // www vs apex consistency
  try {
    const u = new URL(base);
    const withWww = new URL(base);
    const withoutWww = new URL(base);
    if (u.hostname.startsWith("www.")) {
      withoutWww.hostname = u.hostname.slice(4);
    } else {
      withWww.hostname = `www.${u.hostname}`;
    }
    if (withWww.toString() !== withoutWww.toString()) {
      const [wwwRes, apexRes] = await Promise.all([
        fetchWithTimeout(withWww.toString(), { method: "HEAD" }).catch(() => null),
        fetchWithTimeout(withoutWww.toString(), { method: "HEAD" }).catch(() => null),
      ]);
      const canonical = u.hostname.startsWith("www.") ? "www" : "apex";
      const other = canonical === "www" ? "apex" : "www";
      const otherRes = canonical === "www" ? apexRes : wwwRes;
      // If "the other" form also returns 200 (instead of 301/302 to canonical),
      // both are serving the same content — potential duplicate content.
      const dup = otherRes && otherRes.status >= 200 && otherRes.status < 300;
      out.push(
        buildIssue(common, {
          category: "Duplicate Content",
          rule: "www-vs-apex",
          severity: dup ? "warn" : "pass",
          title: dup
            ? `Both ${other} and ${canonical} return 200 — possible duplicate content`
            : `Host redirection is consistent (${canonical})`,
          detail: dup
            ? "Pick one hostname and 301-redirect the other to it."
            : null,
        })
      );

      // ─── Go-Live Checklist: both www and apex reachable? ────────────────
      // Distinct from www-vs-apex (which tests canonicalization). Here we just
      // verify that neither form is completely broken — a connection error or
      // 4xx/5xx on either hostname means typed-URL or backlink traffic to
      // that form silently 404s.
      const reachable = (r: Response | null) =>
        r != null && r.status >= 200 && r.status < 400;
      const wwwOk = reachable(wwwRes);
      const apexOk = reachable(apexRes);
      const bothOk = wwwOk && apexOk;
      const neitherOk = !wwwOk && !apexOk;
      const brokenHost = wwwOk ? withoutWww.hostname : withWww.hostname;
      const brokenStatus = wwwOk
        ? apexRes
          ? String(apexRes.status)
          : "connection error"
        : wwwRes
          ? String(wwwRes.status)
          : "connection error";
      out.push(
        buildIssue(common, {
          category: "Go-Live Checklist",
          rule: "www-both-reachable",
          severity: bothOk ? "pass" : neitherOk ? "fail" : "fail",
          title: bothOk
            ? "Both www and apex hostnames respond"
            : neitherOk
              ? "Neither www nor apex responded"
              : `${brokenHost} is not reachable`,
          detail: bothOk
            ? `www: ${wwwRes?.status ?? "?"} · apex: ${apexRes?.status ?? "?"}`
            : null,
          metadata: bothOk
            ? null
            : {
                current_value: neitherOk
                  ? `Both hostnames failed (www: ${wwwRes?.status ?? "connection error"}, apex: ${apexRes?.status ?? "connection error"})`
                  : `${brokenHost} → ${brokenStatus}`,
                expected_value: "Both hostnames respond with 2xx or 3xx",
                location: neitherOk
                  ? `${withWww.toString()} and ${withoutWww.toString()}`
                  : wwwOk
                    ? withoutWww.toString()
                    : withWww.toString(),
              },
        })
      );
    }
  } catch {
    /* non-fatal */
  }

  // ─── Go-Live Checklist: HTTP → HTTPS redirect ──────────────────────────
  // Only meaningful when the configured base is https. If the florist is
  // explicitly running on http (base doesn't start with https://), the
  // existing `https` rule already flags that — skip here to avoid noise.
  if (base.startsWith("https://")) {
    try {
      const httpUrl = base.replace(/^https:\/\//, "http://");
      // `redirect: "manual"` so we see the redirect response itself, not the
      // final destination. We care about the status code and Location.
      const httpRes = await fetch(httpUrl, {
        method: "HEAD",
        redirect: "manual",
        cache: "no-store",
        signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
        headers: { "user-agent": "MonitoringSystemBot/1.0 (+SEO audit)" },
      }).catch(() => null);

      if (!httpRes) {
        out.push(
          buildIssue(common, {
            category: "Go-Live Checklist",
            rule: "http-redirect",
            severity: "pass",
            title: "HTTP port closed (acceptable)",
            detail:
              "Plain-HTTP requests didn't connect — acceptable if the server / CDN doesn't expose port 80 at all.",
            metadata: {
              current_value: `${httpUrl} → connection refused`,
              location: httpUrl,
            },
          })
        );
      } else {
        const loc = httpRes.headers.get("location") ?? "";
        const isRedirect = httpRes.status >= 300 && httpRes.status < 400;
        const redirectsToHttps = loc.toLowerCase().startsWith("https://");
        const isPermanent = httpRes.status === 301 || httpRes.status === 308;

        let severity: SeoSeverity;
        let title: string;
        if (isRedirect && redirectsToHttps && isPermanent) {
          severity = "pass";
          title = `HTTP → HTTPS redirect is ${httpRes.status} (permanent)`;
        } else if (isRedirect && redirectsToHttps) {
          severity = "warn";
          title = `HTTP → HTTPS redirect is ${httpRes.status} — prefer 301 (permanent)`;
        } else if (isRedirect) {
          severity = "fail";
          title = `HTTP redirects to ${loc || "(no Location header)"} — not HTTPS`;
        } else {
          severity = "fail";
          title = `HTTP returned ${httpRes.status} — no redirect to HTTPS`;
        }

        out.push(
          buildIssue(common, {
            category: "Go-Live Checklist",
            rule: "http-redirect",
            severity,
            title,
            detail: loc || null,
            metadata: {
              current_value: `${httpUrl} → HTTP ${httpRes.status}${loc ? ` Location: ${loc}` : ""}`,
              expected_value: "301 or 308 redirect to the same path on https://",
              location: httpUrl,
            },
          })
        );
      }
    } catch {
      /* non-fatal */
    }
  }

  // ─── Go-Live Checklist: homepage-scoped HTML head + footer checks ────────
  // One fetch, two findings (favicon + default-footer copy).
  try {
    const homeRes = await fetchWithTimeout(base);
    if (homeRes.ok) {
      const homeHtml = await homeRes.text();
      const $ = cheerio.load(homeHtml);

      // Favicon
      const iconLink = $(
        'link[rel="icon"], link[rel="shortcut icon"], link[rel~="icon"]'
      ).first();
      const iconHref = iconLink.attr("href") ?? null;
      out.push(
        buildIssue(common, {
          category: "Go-Live Checklist",
          rule: "favicon",
          severity: iconHref ? "pass" : "fail",
          title: iconHref
            ? "Favicon is declared in <head>"
            : "No favicon declared in <head>",
          detail: iconHref ? iconHref : null,
          metadata: {
            current_value: iconHref
              ? `<link rel="icon" href="${iconHref}">`
              : "(no <link rel=\"icon\"> found on homepage)",
            location: `${base} → <head>`,
          },
        })
      );

      // Default footer description
      const footer = $("footer, [role='contentinfo'], #footer, .footer").first();
      const footerText = footer.text().toLowerCase().replace(/\s+/g, " ").trim();
      const defaultPhrases = [
        "default footer description",
        "your footer here",
        "lorem ipsum",
        "powered by wordpress",
        "powered by shopify",
        "powered by wix",
        "powered by squarespace",
        "footer text goes here",
        "footer content",
        "placeholder text",
      ];
      const matched = defaultPhrases.find((p) => footerText.includes(p));
      out.push(
        buildIssue(common, {
          category: "Go-Live Checklist",
          rule: "footer-default-description",
          severity: matched ? "fail" : "pass",
          title: matched
            ? "Footer contains default/placeholder text"
            : "Footer has custom copy",
          detail: matched ? `Found: "${matched}"` : null,
          metadata: matched
            ? {
                current_value: `"${matched}" appears in footer text`,
                location: `${base} → <footer>`,
                evidence: snippet(footer.text(), 200),
              }
            : null,
        })
      );

      // CDN image delivery — scan <img src> on the homepage and count the
      // fraction served from a known CDN host. We resolve relative URLs
      // against the homepage base, and exclude data: / inline SVG.
      const imageHosts: Array<{ url: string; host: string; isCdn: boolean }> =
        [];
      $("img[src]").each((_, el) => {
        const src = $(el).attr("src") ?? "";
        if (!src || src.startsWith("data:")) return;
        try {
          const u = new URL(src, base);
          if (u.protocol !== "http:" && u.protocol !== "https:") return;
          const host = u.hostname.toLowerCase();
          imageHosts.push({
            url: u.toString(),
            host,
            isCdn: isCdnHost(host),
          });
        } catch {
          /* invalid URL — skip */
        }
      });

      if (imageHosts.length > 0) {
        const cdnCount = imageHosts.filter((i) => i.isCdn).length;
        const originCount = imageHosts.length - cdnCount;
        const pct = Math.round((cdnCount / imageHosts.length) * 100);
        const severity: SeoSeverity =
          pct >= 80 ? "pass" : pct >= 50 ? "warn" : "fail";
        // Sample a handful of offending origin-hosted URLs for evidence.
        const originSamples = imageHosts
          .filter((i) => !i.isCdn)
          .slice(0, 5)
          .map((i) => i.url);
        // Identify the CDN hosts actually in use (for pass/warn context).
        const cdnHostsInUse = Array.from(
          new Set(imageHosts.filter((i) => i.isCdn).map((i) => i.host))
        );

        out.push(
          buildIssue(common, {
            category: "Go-Live Checklist",
            rule: "cdn-images",
            severity,
            title:
              pct >= 80
                ? `${pct}% of homepage images served from a CDN`
                : pct >= 50
                  ? `Only ${pct}% of homepage images served from a CDN`
                  : `Only ${pct}% of homepage images served from a CDN — most are origin-hosted`,
            detail:
              cdnHostsInUse.length > 0
                ? `CDN hosts in use: ${cdnHostsInUse.join(", ")}`
                : null,
            metadata: {
              current_value: `${cdnCount} of ${imageHosts.length} <img> tags use a CDN (${pct}%); ${originCount} served from the origin`,
              expected_value:
                "≥80% of images on a CDN host (Cloudinary, CloudFront, Imgix, Fastly, Shopify CDN, Azure CDN, etc.)",
              location: `${base} → <img> tags`,
              evidence:
                originSamples.length > 0
                  ? `Origin-hosted examples:\n${originSamples.join("\n")}`
                  : null,
            },
          })
        );
      }

      // ─── Go-Live: Store hours displayed ───────────────────────────────
      // Scan the footer + any element with data-hours / .hours-like class.
      // This is a heuristic — we just want to know "does the site display
      // hours somewhere visible".
      const HOURS_PATTERN =
        /(?:mon|tue|wed|thu|fri|sat|sun)[a-z\-\s]*\d{1,2}(?::\d{2})?\s*(?:am|pm)|(?:open|hours)\s*[:\-]\s*\d|\d{1,2}\s*[ap]\.?m\.?\s*[-–—to]+\s*\d{1,2}\s*[ap]\.?m\.?/i;
      const contactRegions = $(
        "[id*='hour' i], [class*='hour' i], [class*='store-info' i], [class*='contact' i]"
      )
        .map((_: number, el: any) => $(el).text())
        .get()
        .join(" ");
      const haystack = `${footerText}\n${contactRegions}`;
      const hoursMatch = haystack.match(HOURS_PATTERN);
      out.push(
        buildIssue(common, {
          category: "Go-Live Checklist",
          rule: "store-hours-displayed",
          severity: hoursMatch ? "pass" : "warn",
          title: hoursMatch
            ? "Store hours displayed on homepage"
            : "No store hours found in footer or contact regions",
          detail: hoursMatch ? snippet(hoursMatch[0], 80) : null,
          metadata: hoursMatch
            ? { current_value: snippet(hoursMatch[0], 120) }
            : {
                current_value:
                  "Footer + .hour/.contact selectors scanned, no time pattern matched",
                location: `${base} → <footer>, [class*='hour'], [class*='contact']`,
              },
        })
      );

      // ─── Go-Live: Image quality (heuristic) ───────────────────────────
      // Use the imageHosts we already collected — fetch metadata + check
      // for tiny / stretched images. Skip when there are no images at all
      // (the existing `no-images` rule already covers that).
      if (imageHosts.length > 0) {
        try {
          const inputs = imageHosts.slice(0, 30).map((h) => {
            const $img = $("img").filter(
              (_: number, el: any) => $(el).attr("src") === h.url || true
            );
            // Find the matching <img> by URL to read width/height attrs.
            let htmlWidth: number | null = null;
            let htmlHeight: number | null = null;
            $("img[src]").each((_: number, el: any) => {
              const src = $(el).attr("src") ?? "";
              if (!src) return;
              try {
                const u = new URL(src, base).toString();
                if (u !== h.url) return;
                const w = parseInt($(el).attr("width") ?? "", 10);
                const ht = parseInt($(el).attr("height") ?? "", 10);
                htmlWidth = isNaN(w) ? null : w;
                htmlHeight = isNaN(ht) ? null : ht;
              } catch {
                /* skip */
              }
            });
            void $img;
            return { src: h.url, htmlWidth, htmlHeight };
          });

          const results = await inspectImageBatch(inputs);
          const failed = results.filter((r) => r.problem !== null);
          const tinyCount = results.filter((r) => r.tiny).length;
          const stretchedCount = results.filter((r) => r.aspectMismatch).length;
          const unreachableCount = results.filter((r) => !r.reachable).length;

          let severity: SeoSeverity;
          let title: string;
          if (unreachableCount > 0) {
            severity = "fail";
            title = `${unreachableCount} broken image${unreachableCount === 1 ? "" : "s"} on the homepage`;
          } else if (failed.length === 0) {
            severity = "pass";
            title = `All ${results.length} homepage images load with healthy dimensions`;
          } else if (failed.length > results.length / 4) {
            severity = "warn";
            title = `${failed.length} of ${results.length} homepage images flagged (tiny / stretched)`;
          } else {
            severity = "warn";
            title = `${failed.length} homepage image${failed.length === 1 ? "" : "s"} flagged`;
          }

          out.push(
            buildIssue(common, {
              category: "Go-Live Checklist",
              rule: "image-quality",
              severity,
              title,
              detail:
                failed.length > 0
                  ? failed
                      .slice(0, 3)
                      .map((r) => `${r.src.split("/").pop()} — ${r.problem}`)
                      .join(" | ")
                  : null,
              metadata: {
                current_value: `${results.length} images checked · ${unreachableCount} unreachable · ${tinyCount} tiny · ${stretchedCount} stretched`,
                expected_value:
                  "All images load with natural dimensions ≥200px and HTML aspect matching natural aspect (±10%)",
                evidence:
                  failed.length > 0
                    ? failed
                        .slice(0, 8)
                        .map((r) => `[${r.tiny ? "TINY" : r.aspectMismatch ? "STRETCH" : "FAIL"}] ${r.src} — ${r.problem}`)
                        .join("\n")
                    : null,
              },
            })
          );
        } catch (e) {
          // sharp / fetch crash — flag as info so it's visible but doesn't
          // gate launch. The user can rerun.
          console.error("[seo] image-quality crashed", e);
        }
      }
    }
  } catch {
    /* non-fatal — homepage may be gated on staging, etc. */
  }

  // ─── Go-Live: Payment SDK loaded on checkout ──────────────────────────
  // Check common checkout URLs for a recognised payment provider script.
  // We don't know the florist's actual checkout URL, so try a few standard
  // paths in order until one returns 2xx.
  try {
    const candidates = [
      `${base}/checkout`,
      `${base}/cart`,
      `${base}/checkout/cart`,
      `${base}/store/checkout`,
    ];
    let checkoutUrl: string | null = null;
    let checkoutHtml: string | null = null;
    for (const url of candidates) {
      try {
        const r = await fetchWithTimeout(url);
        if (r.ok) {
          checkoutHtml = await r.text();
          checkoutUrl = url;
          break;
        }
      } catch {
        /* try next */
      }
    }
    if (checkoutUrl && checkoutHtml) {
      const $c = cheerio.load(checkoutHtml);
      const scriptSrcs = $c("script[src]")
        .map((_: number, el: any) => $c(el).attr("src") ?? "")
        .get()
        .filter(Boolean);

      // Build a single corpus to scan for live/test key fingerprints:
      // script srcs (URLs include client-id query strings) + inline script
      // text (where Stripe/Braintree publishable keys typically live) +
      // data-* attribute values on the <body> and form elements.
      const inlineScripts = $c("script:not([src])")
        .map((_: number, el: any) => $c(el).text())
        .get()
        .join("\n");
      const dataAttrs = $c("[data-stripe-key], [data-publishable-key], [data-key], body, form")
        .map((_: number, el: any) => {
          const attribs = (el as any).attribs ?? {};
          return Object.values(attribs).join(" ");
        })
        .get()
        .join(" ");
      const corpus = [
        scriptSrcs.join("\n"),
        inlineScripts,
        dataAttrs,
        // Last-resort full-HTML scan for the unmistakable key prefixes.
        checkoutHtml.length < 1_000_000 ? checkoutHtml : "",
      ].join("\n");

      // Each provider has a fingerprint for SDK presence + distinctive
      // live-key and test-key patterns. References:
      //   Stripe   — pk_live_… (live) vs pk_test_… (test)
      //   Square   — sq0idp-… (prod) vs sandbox-sq0idb-… (sandbox)
      //   PayPal   — sandbox.paypal.com or sb-…@ (test) vs live SDK URL
      //   Braintree— production_… (live) vs sandbox_… (sandbox)
      //   Authorize.Net — accept.authorize.net (live) vs apitest.authorize.net
      //   Adyen    — checkoutshopper-live.adyen.com vs checkoutshopper-test
      const PROVIDERS = [
        {
          name: "Stripe",
          sdk: /js\.stripe\.com/i,
          live: /pk_live_[A-Za-z0-9]{16,}/,
          test: /pk_test_[A-Za-z0-9]{16,}/,
        },
        {
          name: "Square",
          sdk: /squareup\.com|square-cdn|web\.squarecdn\.com/i,
          live: /sq0idp-[A-Za-z0-9_-]{16,}/,
          test: /sandbox-sq0idb-[A-Za-z0-9_-]{16,}/,
        },
        {
          name: "PayPal",
          sdk: /paypal\.com\/sdk|paypalobjects\.com/i,
          live: /\bwww\.paypal\.com\/sdk\/js|paypalobjects\.com\/api\/checkout\b/i,
          test: /sandbox\.paypal\.com|sb-[a-z0-9]+@/i,
        },
        {
          name: "Braintree",
          sdk: /braintreegateway\.com|braintree-api|js\.braintreegateway\.com/i,
          live: /production_[a-z0-9_]+/i,
          test: /sandbox_[a-z0-9_]+/i,
        },
        {
          name: "Authorize.Net",
          sdk: /authorize\.net/i,
          live: /\baccept\.authorize\.net|api\.authorize\.net\b/i,
          test: /\bapitest\.authorize\.net|jstest\.authorize\.net\b/i,
        },
        {
          name: "Adyen",
          sdk: /checkoutshopper-(live|test)\.adyen\.com/i,
          live: /checkoutshopper-live\.adyen\.com/i,
          test: /checkoutshopper-test\.adyen\.com/i,
        },
      ] as const;

      type Detection = {
        provider: string;
        mode: "live" | "test" | "unknown";
        evidenceSnippet: string | null;
      };
      const detections: Detection[] = [];
      for (const p of PROVIDERS) {
        if (!p.sdk.test(corpus)) continue;
        const liveMatch = corpus.match(p.live);
        const testMatch = corpus.match(p.test);
        if (liveMatch) {
          detections.push({
            provider: p.name,
            mode: "live",
            // Mask key bodies, keep just the prefix + last 4 chars.
            evidenceSnippet: maskKey(liveMatch[0]),
          });
        } else if (testMatch) {
          detections.push({
            provider: p.name,
            mode: "test",
            evidenceSnippet: maskKey(testMatch[0]),
          });
        } else {
          detections.push({
            provider: p.name,
            mode: "unknown",
            evidenceSnippet: null,
          });
        }
      }

      // Rule 1: payment-loaded — is a payment SDK present at all?
      out.push(
        buildIssue(common, {
          category: "Go-Live Checklist",
          rule: "payment-loaded",
          severity: detections.length > 0 ? "pass" : "warn",
          title:
            detections.length > 0
              ? `Payment SDK detected: ${detections.map((d) => d.provider).join(", ")}`
              : "No recognised payment SDK on checkout page",
          detail: checkoutUrl,
          metadata: {
            current_value:
              detections.length > 0
                ? `${detections.map((d) => d.provider).join(", ")} loaded on ${checkoutUrl}`
                : `Checked ${candidates.length} candidate URL(s); ${scriptSrcs.length} script tag(s) inspected; none matched a known provider`,
            location: checkoutUrl,
          },
        })
      );

      // Rule 2: web-processing-live — are the keys production keys?
      if (detections.length > 0) {
        const live = detections.filter((d) => d.mode === "live");
        const test = detections.filter((d) => d.mode === "test");
        const unknown = detections.filter((d) => d.mode === "unknown");
        let severity: SeoSeverity;
        let title: string;
        if (test.length > 0) {
          severity = "fail";
          title = `${test.map((d) => d.provider).join(", ")} using TEST/SANDBOX keys`;
        } else if (live.length > 0 && unknown.length === 0) {
          severity = "pass";
          title = `${live.map((d) => d.provider).join(", ")} using LIVE keys`;
        } else if (live.length > 0) {
          severity = "warn";
          title = `${live.map((d) => d.provider).join(", ")} live; mode unclear for ${unknown.map((d) => d.provider).join(", ")}`;
        } else {
          // Only "unknown" — SDK loaded but no key fingerprint visible.
          // This often means the keys are server-rendered into the page
          // only when a real cart exists. We can't tell from a guest visit.
          severity = "warn";
          title = `Payment SDK loaded but key mode is unclear`;
        }
        const evidenceLines = detections
          .filter((d) => d.evidenceSnippet)
          .map(
            (d) =>
              `${d.provider}: ${d.mode.toUpperCase()} (${d.evidenceSnippet})`
          );
        out.push(
          buildIssue(common, {
            category: "Go-Live Checklist",
            rule: "web-processing-live",
            severity,
            title,
            detail:
              test.length > 0
                ? "Test/sandbox keys leak real-money orders into the test environment — flip to live keys before launch."
                : null,
            metadata: {
              current_value: detections
                .map((d) => `${d.provider}: ${d.mode}`)
                .join(" · "),
              expected_value:
                "Production / live keys only on the public site",
              location: checkoutUrl,
              evidence: evidenceLines.length ? evidenceLines.join("\n") : null,
            },
          })
        );
      }
    }
    // Silent if no checkout URL found — many sites don't expose one at a
    // standard path; we don't want to fail every audit on that.
  } catch {
    /* non-fatal */
  }

  // ─── Go-Live: Domain registrar + expiry (WHOIS) ───────────────────────
  try {
    const whoisInfo = await getWhoisInfo(base);
    if (whoisInfo && !whoisInfo.error) {
      // Registrar match — heuristic against EXPECTED_REGISTRAR env, default 'hana'.
      const isHana = isHanaOwned(whoisInfo);
      out.push(
        buildIssue(common, {
          category: "Go-Live Checklist",
          rule: "domain-registrar",
          severity: isHana ? "pass" : "warn",
          title: isHana
            ? "Domain is in the expected registrar"
            : "Domain not yet at expected registrar",
          detail: whoisInfo.registrar ?? whoisInfo.registrantOrg,
          metadata: {
            current_value: [
              whoisInfo.registrar
                ? `Registrar: ${whoisInfo.registrar}`
                : null,
              whoisInfo.registrantOrg
                ? `Registrant Org: ${whoisInfo.registrantOrg}`
                : null,
            ]
              .filter(Boolean)
              .join(" · "),
            location: whoisInfo.domain,
          },
        })
      );

      // Domain expiry
      if (whoisInfo.daysUntilExpiry != null) {
        const days = whoisInfo.daysUntilExpiry;
        const sev: SeoSeverity =
          days < 0 ? "fail" : days < 7 ? "fail" : days < 30 ? "warn" : "pass";
        out.push(
          buildIssue(common, {
            category: "Go-Live Checklist",
            rule: "domain-expiry",
            severity: sev,
            title:
              days < 0
                ? `Domain EXPIRED ${Math.abs(days)} days ago`
                : days < 30
                  ? `Domain expires in ${days} days`
                  : `Domain valid for ${days} more days`,
            detail: whoisInfo.expiresIso?.slice(0, 10) ?? null,
            metadata: {
              current_value:
                whoisInfo.expiresIso?.slice(0, 10) ?? "(unknown)",
              location: whoisInfo.domain,
            },
          })
        );
      }
    }
  } catch (e) {
    console.error("[seo] whois check crashed", e);
  }

  return out;
}

// ---------- per-route HTML checks ------------------------------------------

/**
 * Per-route category-page data returned from runRouteChecks so the audit
 * runner can aggregate category-product-count findings site-wide.
 *
 * `null` means "not a category page" (based on the configured url pattern
 * or default). `productCount` is the number of unique internal hrefs on the
 * page that match the product URL pattern.
 */
type CategorySnapshot = {
  path: string;
  url: string;
  productCount: number;
} | null;

type NavSnapshot = {
  path: string;
  /** Count of links inside <nav>, <header nav>, or [role='navigation']. */
  primaryLinkCount: number;
  /** Count of links inside <footer>, [role='contentinfo'], #footer, .footer */
  footerLinkCount: number;
};

async function runRouteChecks(
  website: Website,
  route: Route,
  auditId: string,
  env: SeoEnvironment = "live"
): Promise<{
  issues: IssueInput[];
  title: string | null;
  description: string | null;
  categorySnapshot: CategorySnapshot;
  navSnapshot: NavSnapshot;
}> {
  const url = fullUrl(website.base_url, route.path);
  const common: IssueBase = {
    audit_id: auditId,
    website_id: website.id,
    route_id: route.id,
    env,
  };
  const issues: IssueInput[] = [];

  let html: string;
  try {
    const res = await fetchWithTimeout(url);
    if (!res.ok) {
      issues.push(
        buildIssue(common, {
          category: "Accessibility/Findability",
          rule: "page-reachable",
          severity: res.status >= 500 ? "fail" : "warn",
          title: `Page returned HTTP ${res.status}`,
          detail: url,
          metadata: {
            current_value: `HTTP ${res.status}`,
            expected_value: "HTTP 200",
            location: url,
          },
        })
      );
      return { issues, title: null, description: null, categorySnapshot: null, navSnapshot: { path: route.path, primaryLinkCount: 0, footerLinkCount: 0 } };
    }
    html = await res.text();
  } catch (e: any) {
    issues.push(
      buildIssue(common, {
        category: "Accessibility/Findability",
        rule: "page-reachable",
        severity: "fail",
        title: "Page failed to fetch",
        detail: e?.message ?? "unknown error",
        metadata: {
          current_value: `Fetch error: ${e?.message ?? "unknown"}`,
          location: url,
        },
      })
    );
    return { issues, title: null, description: null, categorySnapshot: null, navSnapshot: { path: route.path, primaryLinkCount: 0, footerLinkCount: 0 } };
  }

  const $ = cheerio.load(html);
  const head = $("head");

  // --- Go-Live Checklist: HTML head essentials -------------------------
  // Viewport
  const viewport = head.find('meta[name="viewport" i]').attr("content") ?? null;
  issues.push(
    buildIssue(common, {
      category: "Go-Live Checklist",
      rule: "viewport-meta",
      severity: viewport ? "pass" : "fail",
      title: viewport
        ? "Viewport meta tag present"
        : "Missing <meta name=\"viewport\">",
      detail: viewport,
      metadata: {
        current_value: viewport
          ? `content="${viewport}"`
          : "(no <meta name=\"viewport\"> tag)",
        location: `${url} → <head>`,
      },
    })
  );

  // HTML lang attribute
  const htmlLang = $("html").attr("lang") ?? null;
  issues.push(
    buildIssue(common, {
      category: "Go-Live Checklist",
      rule: "html-lang",
      severity: htmlLang && htmlLang.trim() ? "pass" : "fail",
      title:
        htmlLang && htmlLang.trim()
          ? `<html lang="${htmlLang}">`
          : "Missing lang attribute on <html>",
      detail: htmlLang ?? null,
      metadata: {
        current_value:
          htmlLang && htmlLang.trim()
            ? `lang="${htmlLang}"`
            : "(no lang attribute on <html>)",
        location: `${url} → <html>`,
      },
    })
  );

  // Charset meta — either <meta charset="..."> or the legacy http-equiv form
  const charset =
    head.find("meta[charset]").attr("charset") ??
    head
      .find('meta[http-equiv="Content-Type" i]')
      .attr("content")
      ?.match(/charset=([\w-]+)/i)?.[1] ??
    null;
  const isUtf8 = charset ? /^utf-?8$/i.test(charset) : false;
  issues.push(
    buildIssue(common, {
      category: "Go-Live Checklist",
      rule: "charset-meta",
      severity: charset ? (isUtf8 ? "pass" : "warn") : "fail",
      title: charset
        ? isUtf8
          ? "Charset declared (UTF-8)"
          : `Charset declared (${charset}) — UTF-8 recommended`
        : "Missing charset declaration",
      detail: charset,
      metadata: {
        current_value: charset ?? "(no charset declared)",
        expected_value: "<meta charset=\"utf-8\"> within the first 1024 bytes of <head>",
        location: `${url} → <head>`,
      },
    })
  );

  // --- Title ------------------------------------------------------------
  const title = head.find("title").first().text().trim() || null;
  if (!title) {
    issues.push(
      buildIssue(common, {
        category: "Meta Tags",
        rule: "missing-title",
        severity: "fail",
        title: "Missing <title> tag",
        detail: null,
        metadata: {
          current_value: "(no <title> tag in <head>)",
          location: `${url}  →  <head>`,
        },
      })
    );
  } else {
    issues.push(
      buildIssue(common, {
        category: "Meta Tags",
        rule: "title-present",
        severity: "pass",
        title: "Title tag present",
        detail: title,
        metadata: { current_value: `"${title}" (${title.length} chars)` },
      })
    );
    if (title.length < 30 || title.length > 70) {
      issues.push(
        buildIssue(common, {
          category: "Meta Tags",
          rule: "title-length",
          severity: "warn",
          title: `Title length is ${title.length} chars (recommended 30–70)`,
          detail: title,
          metadata: {
            current_value: `"${title}" (${title.length} characters)`,
            expected_value:
              title.length < 30
                ? "30–70 characters — this is too short"
                : "30–70 characters — this is too long and will be truncated in SERPs (~60 char limit)",
            location: `${url}  →  <head> > <title>`,
            evidence: snippet(title),
          },
        })
      );
    }
  }

  // --- Meta description -------------------------------------------------
  const description =
    head.find('meta[name="description"]').attr("content")?.trim() || null;
  if (!description) {
    issues.push(
      buildIssue(common, {
        category: "Meta Tags",
        rule: "missing-description",
        severity: "fail",
        title: "Missing meta description",
        detail: null,
        metadata: {
          current_value: "(no <meta name=\"description\"> tag in <head>)",
          location: `${url}  →  <head>`,
        },
      })
    );
  } else if (description.length < 70 || description.length > 170) {
    issues.push(
      buildIssue(common, {
        category: "Meta Tags",
        rule: "description-length",
        severity: "warn",
        title: `Meta description is ${description.length} chars (recommended 70–170)`,
        detail: description,
        metadata: {
          current_value: `"${description}" (${description.length} characters)`,
          expected_value:
            description.length < 70
              ? "70–170 characters — this is too short"
              : "70–170 characters — this is too long and will be truncated (~155 chars on desktop)",
          location: `${url}  →  <head> > <meta name="description">`,
          evidence: snippet(description),
        },
      })
    );
  } else {
    issues.push(
      buildIssue(common, {
        category: "Meta Tags",
        rule: "description-present",
        severity: "pass",
        title: "Meta description is present and well-sized",
        detail: null,
        metadata: { current_value: `${description.length} characters` },
      })
    );
  }

  // --- Headings ---------------------------------------------------------
  const h1Count = $("h1").length;
  if (h1Count === 0) {
    issues.push(
      buildIssue(common, {
        category: "Headings",
        rule: "missing-h1",
        severity: "fail",
        title: "No <h1> on page",
        detail: null,
        metadata: {
          current_value: "0 <h1> elements found",
          location: `${url}  →  <body>`,
        },
      })
    );
  } else if (h1Count > 1) {
    const h1Texts = $("h1")
      .map((_, el) => $(el).text().trim())
      .get()
      .filter(Boolean)
      .slice(0, 5);
    issues.push(
      buildIssue(common, {
        category: "Headings",
        rule: "multiple-h1",
        severity: "warn",
        title: `Page has ${h1Count} <h1> tags (recommended: 1)`,
        detail: null,
        metadata: {
          current_value: `${h1Count} <h1> elements`,
          location: `${url}  →  multiple <h1> in <body>`,
          evidence: h1Texts.map((t, i) => `${i + 1}. "${snippet(t, 80)}"`).join("\n"),
        },
      })
    );
  } else {
    const h1Text = $("h1").first().text().trim();
    issues.push(
      buildIssue(common, {
        category: "Headings",
        rule: "h1-ok",
        severity: "pass",
        title: "Exactly one <h1> on page",
        detail: h1Text.slice(0, 120),
        metadata: { current_value: snippet(h1Text, 120) },
      })
    );
  }

  // --- Canonical --------------------------------------------------------
  const canonical = head.find('link[rel="canonical"]').attr("href")?.trim();
  if (!canonical) {
    issues.push(
      buildIssue(common, {
        category: "Duplicate Content",
        rule: "missing-canonical",
        severity: "warn",
        title: "Missing canonical tag",
        detail: null,
        metadata: {
          current_value: "(no <link rel=\"canonical\"> in <head>)",
          location: `${url}  →  <head>`,
          expected_value: `<link rel="canonical" href="${url}">`,
        },
      })
    );
  } else {
    issues.push(
      buildIssue(common, {
        category: "Duplicate Content",
        rule: "canonical-present",
        severity: "pass",
        title: "Canonical tag present",
        detail: canonical,
        metadata: { current_value: canonical },
      })
    );
  }

  // --- Meta robots / meta refresh --------------------------------------
  const metaRobots = head.find('meta[name="robots"]').attr("content")?.trim();
  if (metaRobots && /noindex/i.test(metaRobots)) {
    issues.push(
      buildIssue(common, {
        category: "Accessibility/Findability",
        rule: "meta-noindex",
        severity: "fail",
        title: "Page is marked noindex",
        detail: metaRobots,
        metadata: {
          current_value: `<meta name="robots" content="${metaRobots}">`,
          location: `${url}  →  <head> > <meta name="robots">`,
          evidence: metaRobots,
        },
      })
    );
  }
  if (head.find('meta[http-equiv="refresh"]').length > 0) {
    const refreshVal = head
      .find('meta[http-equiv="refresh"]')
      .attr("content");
    issues.push(
      buildIssue(common, {
        category: "Accessibility/Findability",
        rule: "meta-refresh",
        severity: "fail",
        title: "Meta refresh tag present (do not use)",
        detail: null,
        metadata: {
          current_value: `<meta http-equiv="refresh" content="${refreshVal ?? ""}">`,
          location: `${url}  →  <head> > <meta http-equiv="refresh">`,
        },
      })
    );
  }

  // --- Open Graph ------------------------------------------------------
  const ogTitle = head.find('meta[property="og:title"]').attr("content");
  const ogDesc = head.find('meta[property="og:description"]').attr("content");
  const ogImage = head.find('meta[property="og:image"]').attr("content");
  const ogAll = Boolean(ogTitle && ogDesc && ogImage);
  const missing: string[] = [];
  if (!ogTitle) missing.push("og:title");
  if (!ogDesc) missing.push("og:description");
  if (!ogImage) missing.push("og:image");
  issues.push(
    buildIssue(common, {
      category: "Social Integration",
      rule: "open-graph",
      severity: ogAll ? "pass" : "warn",
      title: ogAll
        ? "Open Graph tags present"
        : "Missing one or more Open Graph tags",
      detail: ogAll
        ? null
        : `og:title=${!!ogTitle}, og:description=${!!ogDesc}, og:image=${!!ogImage}`,
      metadata: ogAll
        ? null
        : {
            current_value: `Missing: ${missing.join(", ")}`,
            location: `${url}  →  <head>`,
            expected_value: "og:title, og:description, and og:image all set",
          },
    })
  );

  // --- Twitter cards ---------------------------------------------------
  const twCard = head.find('meta[name="twitter:card"]').attr("content");
  issues.push(
    buildIssue(common, {
      category: "Social Integration",
      rule: "twitter-card",
      severity: twCard ? "pass" : "warn",
      title: twCard ? `Twitter card present (${twCard})` : "Twitter card missing",
      detail: null,
      metadata: twCard
        ? { current_value: `twitter:card = "${twCard}"` }
        : {
            current_value: "(no <meta name=\"twitter:card\"> in <head>)",
            location: `${url}  →  <head>`,
          },
    })
  );

  // --- Images alt text -------------------------------------------------
  const imgs = $("img");
  const missingAltSrcs: string[] = [];
  imgs.each((_, el) => {
    const alt = $(el).attr("alt");
    if (alt === undefined || alt.trim() === "") {
      const src = ($(el).attr("src") ?? "").trim();
      if (src) missingAltSrcs.push(src);
    }
  });
  const missingAlt = missingAltSrcs.length;
  if (imgs.length === 0) {
    issues.push(
      buildIssue(common, {
        category: "Images",
        rule: "no-images",
        severity: "info",
        title: "No <img> tags on page",
        detail: null,
      })
    );
  } else if (missingAlt === 0) {
    issues.push(
      buildIssue(common, {
        category: "Images",
        rule: "img-alt",
        severity: "pass",
        title: `All ${imgs.length} images have alt text`,
        detail: null,
        metadata: { current_value: `${imgs.length} images, 0 missing alt` },
      })
    );
  } else {
    issues.push(
      buildIssue(common, {
        category: "Images",
        rule: "img-alt",
        severity: "fail",
        title: `${missingAlt} of ${imgs.length} images missing alt text`,
        detail: null,
        metadata: {
          current_value: `${missingAlt} of ${imgs.length} <img> tags have no alt (or alt=\"\")`,
          location: `${url}  →  <body> <img>`,
          evidence:
            "Offending images:\n" +
            missingAltSrcs
              .slice(0, 6)
              .map((s, i) => `${i + 1}. ${snippet(s, 140)}`)
              .join("\n") +
            (missingAltSrcs.length > 6
              ? `\n…and ${missingAltSrcs.length - 6} more`
              : ""),
        },
      })
    );
  }

  // --- Structured data -------------------------------------------------
  const jsonLd = $('script[type="application/ld+json"]');
  issues.push(
    buildIssue(common, {
      category: "Structured Data",
      rule: "json-ld",
      severity: jsonLd.length > 0 ? "pass" : "info",
      title:
        jsonLd.length > 0
          ? `${jsonLd.length} JSON-LD block(s) found`
          : "No structured data (JSON-LD) — optional",
      detail: null,
    })
  );

  // --- URL hygiene -----------------------------------------------------
  const pathPart = new URL(url).pathname;
  if (/[A-Z]/.test(pathPart)) {
    issues.push(
      buildIssue(common, {
        category: "URL Structure",
        rule: "lowercase-url",
        severity: "warn",
        title: "URL path contains uppercase characters",
        detail: pathPart,
        metadata: {
          current_value: pathPart,
          expected_value: pathPart.toLowerCase(),
          location: url,
        },
      })
    );
  }
  if (/_/.test(pathPart) && pathPart !== "/") {
    issues.push(
      buildIssue(common, {
        category: "URL Structure",
        rule: "hyphens-not-underscores",
        severity: "warn",
        title: "URL path uses underscores (prefer hyphens)",
        detail: pathPart,
        metadata: {
          current_value: pathPart,
          expected_value: pathPart.replace(/_/g, "-"),
          location: url,
        },
      })
    );
  }

  // --- Render-blocking assets -----------------------------------------
  const blockingScriptSrcs: string[] = [];
  $("head script[src]").each((_, el) => {
    const $el = $(el);
    if (!$el.attr("async") && !$el.attr("defer")) {
      const src = ($el.attr("src") ?? "").trim();
      if (src) blockingScriptSrcs.push(src);
    }
  });
  const blockingScripts = blockingScriptSrcs.length;
  const blockingStyleHrefs = $('head link[rel="stylesheet"]')
    .map((_, el) => ($(el).attr("href") ?? "").trim())
    .get()
    .filter(Boolean);
  const blockingStyles = blockingStyleHrefs.length;
  if (blockingScripts > 2 || blockingStyles > 3) {
    const list = [
      ...blockingScriptSrcs.slice(0, 4).map((s) => `<script src="${s}">`),
      ...blockingStyleHrefs.slice(0, 4).map((s) => `<link rel="stylesheet" href="${s}">`),
    ];
    issues.push(
      buildIssue(common, {
        category: "Technical",
        rule: "render-blocking",
        severity: "warn",
        title: `${blockingScripts} blocking script(s) and ${blockingStyles} blocking stylesheet(s) in <head>`,
        detail: "Move non-critical scripts to async/defer; consider inlining critical CSS.",
        metadata: {
          current_value: `${blockingScripts} blocking <script>, ${blockingStyles} blocking <link rel="stylesheet">`,
          expected_value: "≤ 2 blocking scripts and ≤ 3 blocking stylesheets (or defer/async them)",
          location: `${url}  →  <head>`,
          evidence: list.join("\n"),
        },
      })
    );
  } else {
    issues.push(
      buildIssue(common, {
        category: "Technical",
        rule: "render-blocking",
        severity: "pass",
        title: `Render-blocking assets within limits (${blockingScripts} scripts, ${blockingStyles} styles)`,
        detail: null,
      })
    );
  }

  // --- Nested HTML tables (layout smell) ------------------------------
  const nestedTables = $("table table").length;
  if (nestedTables > 0) {
    issues.push(
      buildIssue(common, {
        category: "Technical",
        rule: "html-nested-tables",
        severity: "warn",
        title: `${nestedTables} nested <table> element(s) detected`,
        detail: "Avoid using tables for page layout.",
      })
    );
  }

  // --- JS-only rendering (SPA shell) ----------------------------------
  const bodyText = $("body").clone().find("script, style, noscript").remove().end().text();
  const bodyTextLen = bodyText.replace(/\s+/g, " ").trim().length;
  if (bodyTextLen < 200) {
    issues.push(
      buildIssue(common, {
        category: "Technical",
        rule: "js-dependency",
        severity: "warn",
        title: `Initial HTML body has only ${bodyTextLen} chars of text — likely JS-rendered`,
        detail: "Crawlers may not see content. Consider server-side rendering for key pages.",
      })
    );
  } else {
    issues.push(
      buildIssue(common, {
        category: "Technical",
        rule: "js-dependency",
        severity: "pass",
        title: `Initial HTML contains meaningful text (${bodyTextLen} chars)`,
        detail: null,
      })
    );
  }

  // --- Template / placeholder copy ------------------------------------
  const placeholderPatterns = [
    /\blorem\s+ipsum\b/i,
    /\bTODO\b/,
    /\byour\s+text\s+here\b/i,
    /\[insert[^\]]*\]/i,
    /\bplaceholder\b/i,
    /\bsample\s+text\b/i,
  ];
  const matched = placeholderPatterns
    .map((re) => {
      const m = bodyText.match(re);
      if (!m) return null;
      // Capture ~60 chars of surrounding context for the evidence field.
      const idx = bodyText.indexOf(m[0]);
      const start = Math.max(0, idx - 30);
      const end = Math.min(bodyText.length, idx + m[0].length + 30);
      return { hit: m[0], context: bodyText.slice(start, end) };
    })
    .filter((m): m is { hit: string; context: string } => Boolean(m));
  if (matched.length > 0) {
    issues.push(
      buildIssue(common, {
        category: "Technical",
        rule: "template-content",
        severity: "fail",
        title: `Placeholder copy on page: ${matched.slice(0, 3).map((m) => m.hit).join(", ")}`,
        detail: "Remove template content before publishing.",
        metadata: {
          current_value: matched.map((m) => `"${m.hit}"`).join(", "),
          location: `${url}  →  <body>`,
          evidence: matched
            .slice(0, 3)
            .map((m) => `…${snippet(m.context, 120)}…`)
            .join("\n"),
        },
      })
    );
  }

  // --- External link attributes (nofollow / noopener) -----------------
  const baseHost = new URL(website.base_url).hostname.toLowerCase();
  let externalCount = 0;
  let externalWithoutRel = 0;
  $("a[href]").each((_, el) => {
    const href = $(el).attr("href") ?? "";
    if (!/^https?:\/\//i.test(href)) return;
    try {
      const u = new URL(href);
      if (u.hostname.toLowerCase() === baseHost) return;
      externalCount++;
      const rel = ($(el).attr("rel") ?? "").toLowerCase();
      if (!/nofollow|noopener|noreferrer|ugc|sponsored/.test(rel)) {
        externalWithoutRel++;
      }
    } catch {
      /* malformed href */
    }
  });
  if (externalCount > 0) {
    if (externalWithoutRel === 0) {
      issues.push(
        buildIssue(common, {
          category: "Links",
          rule: "nofollow-external",
          severity: "pass",
          title: `All ${externalCount} external links have rel attributes`,
          detail: null,
        })
      );
    } else if (externalWithoutRel >= externalCount / 2) {
      // Collect a few example hrefs to show the engineer
      const examples: string[] = [];
      $("a[href]").each((_, el) => {
        if (examples.length >= 5) return;
        const href = $(el).attr("href") ?? "";
        if (!/^https?:\/\//i.test(href)) return;
        try {
          const u = new URL(href);
          if (u.hostname.toLowerCase() === baseHost) return;
          const rel = ($(el).attr("rel") ?? "").toLowerCase();
          if (!/nofollow|noopener|noreferrer|ugc|sponsored/.test(rel)) {
            examples.push(href);
          }
        } catch {
          /* skip */
        }
      });
      issues.push(
        buildIssue(common, {
          category: "Links",
          rule: "nofollow-external",
          severity: "warn",
          title: `${externalWithoutRel} of ${externalCount} external links lack rel="nofollow noopener"`,
          detail: "Add noopener to prevent tabnabbing; nofollow for untrusted sources.",
          metadata: {
            current_value: `${externalWithoutRel} of ${externalCount} external <a> tags have no rel attribute`,
            location: `${url}  →  <a href="http…"> with no rel=`,
            evidence:
              "Example hrefs missing rel:\n" +
              examples.map((h, i) => `${i + 1}. ${snippet(h, 120)}`).join("\n"),
          },
        })
      );
    }
  }

  // --- Breadcrumbs (only on non-home routes) --------------------------
  if (route.path !== "/" && route.path !== "") {
    const hasBreadcrumb =
      $('nav[aria-label*="breadcrumb" i]').length > 0 ||
      $("ol.breadcrumb, ul.breadcrumb").length > 0 ||
      $('[itemtype*="BreadcrumbList" i]').length > 0 ||
      $('script[type="application/ld+json"]')
        .toArray()
        .some((s) => /BreadcrumbList/i.test($(s).text()));
    issues.push(
      buildIssue(common, {
        category: "Navigation",
        rule: "breadcrumbs",
        severity: hasBreadcrumb ? "pass" : "warn",
        title: hasBreadcrumb
          ? "Breadcrumb markup detected"
          : "No breadcrumb markup detected",
        detail: hasBreadcrumb
          ? null
          : "Add semantic breadcrumb (nav/ol with schema.org BreadcrumbList).",
      })
    );
  }

  // --- Anchor text quality --------------------------------------------
  const anchors = $("a");
  const genericPatterns = /^(click here|read more|learn more|here|more|this)\.?$/i;
  let genericCount = 0;
  anchors.each((_, el) => {
    const text = $(el).text().trim();
    if (text && genericPatterns.test(text)) genericCount++;
  });
  if (anchors.length > 0 && genericCount > 0) {
    issues.push(
      buildIssue(common, {
        category: "Links",
        rule: "anchor-text",
        severity: genericCount >= anchors.length / 5 ? "warn" : "info",
        title: `${genericCount} link(s) use generic anchor text ("click here", "read more", etc.)`,
        detail: "Prefer descriptive anchor text that names the destination.",
      })
    );
  }

  // ─── Go-Live Checklist: category product count ──────────────────────────
  // Detect whether this route's path matches the website's category URL
  // pattern. If so, count unique internal hrefs matching the product URL
  // pattern. The aggregated `category-product-count` issue is emitted by
  // the audit runner once all routes have been crawled.
  let categorySnapshot: CategorySnapshot = null;
  try {
    const categoryRe = compileRegex(
      website.category_url_pattern,
      DEFAULT_CATEGORY_URL_PATTERN
    );
    if (categoryRe.test(route.path)) {
      const productRe = compileRegex(
        website.product_url_pattern,
        DEFAULT_PRODUCT_URL_PATTERN
      );
      const baseHost = new URL(website.base_url).hostname.toLowerCase();
      const uniqueProductPaths = new Set<string>();
      $("a[href]").each((_, el) => {
        const href = $(el).attr("href") ?? "";
        if (!href) return;
        try {
          const u = new URL(href, url);
          if (u.protocol !== "http:" && u.protocol !== "https:") return;
          if (u.hostname.toLowerCase() !== baseHost) return; // internal only
          if (!productRe.test(u.pathname)) return;
          u.hash = "";
          u.search = "";
          uniqueProductPaths.add(u.pathname.replace(/\/+$/, ""));
        } catch {
          /* invalid href — skip */
        }
      });
      categorySnapshot = {
        path: route.path,
        url,
        productCount: uniqueProductPaths.size,
      };
    }
  } catch {
    /* regex compilation or URL parsing issue — skip silently */
  }

  // ─── Go-Live: capture nav snapshot for cross-route consistency check ───
  // Counted in the audit runner's aggregator (see runSeoAudit).
  const navSnapshot: NavSnapshot = {
    path: route.path,
    primaryLinkCount: $(
      "nav a[href], header a[href], [role='navigation'] a[href]"
    ).length,
    footerLinkCount: $(
      "footer a[href], [role='contentinfo'] a[href], #footer a[href], .footer a[href]"
    ).length,
  };

  return { issues, title, description, categorySnapshot, navSnapshot };
}

// ---------- manual-only checklist items ------------------------------------

function manualChecklistItems(
  auditId: string,
  websiteId: string,
  env: SeoEnvironment = "live"
): IssueInput[] {
  const mk = (category: string, rule: string, title: string): IssueInput =>
    buildIssue(
      { audit_id: auditId, website_id: websiteId, route_id: null, env },
      { category, rule, severity: "manual", title, detail: null }
    );
  // Only items that genuinely need a real browser or human judgement remain
  // manual. Everything else (pagespeed, W3C, footer, broken links, directory
  // structure, spelling, breadcrumbs, anchor text, render-blocking, template
  // content, favicon, viewport, html-lang, charset) is evaluated programmatically.
  return [
    mk(
      "Technical",
      "browser-compat",
      "Cross-browser + device check (requires real browsers)"
    ),

    // Go-Live Checklist — items that can only be verified by a human or by
    // inspecting systems outside this app (HanaPos admin, Azure, registrar).
    mk(
      "Go-Live Checklist",
      "test-order-placed",
      "Place one real credit-card test order and cancel it"
    ),
    mk(
      "Go-Live Checklist",
      "seo-team-approval",
      "SEO team has reviewed and approved the site for launch"
    ),
    mk(
      "Go-Live Checklist",
      "domain-credentials-saved",
      "Domain credentials saved in the shared Hana credentials sheet"
    ),
    // domain-transferred → automated as `domain-registrar` via WHOIS
    mk(
      "Go-Live Checklist",
      "azure-service-group-general",
      "Azure App Service moved from 'staging' to 'general' resource group"
    ),
    // web-processing-enabled → automated as `web-processing-live`
    // (scans checkout HTML for live vs test key fingerprints).
    // image-review-done   → automated as `image-quality`
    // menu-rendering-qa   → automated as `nav-consistency`
    // store-hours-displayed → automated as the same rule id (now site-level)
    // domain-transferred  → automated as `domain-registrar` (WHOIS)
    mk(
      "Go-Live Checklist",
      "delivery-areas-configured",
      "Delivery cities / zip codes / funeral homes match florist's intake list"
    ),
  ];
}

// ---------- cross-route checks ---------------------------------------------

function crossRouteChecks(
  auditId: string,
  websiteId: string,
  collected: { route: Route; title: string | null; description: string | null }[],
  env: SeoEnvironment = "live"
): IssueInput[] {
  const out: IssueInput[] = [];
  const siteBase: IssueBase = {
    audit_id: auditId,
    website_id: websiteId,
    route_id: null,
    env,
  };
  const byTitle = new Map<string, Route[]>();
  const byDesc = new Map<string, Route[]>();
  for (const { route, title, description } of collected) {
    if (title) {
      const arr = byTitle.get(title) ?? [];
      arr.push(route);
      byTitle.set(title, arr);
    }
    if (description) {
      const arr = byDesc.get(description) ?? [];
      arr.push(route);
      byDesc.set(description, arr);
    }
  }
  for (const [title, routes] of byTitle) {
    if (routes.length > 1) {
      out.push(
        buildIssue(
          siteBase,
          {
            category: "Meta Tags",
            rule: "duplicate-title",
            severity: "fail",
            title: `Duplicate <title> on ${routes.length} pages`,
            detail: `"${title.slice(0, 80)}" → ${routes
              .map((r) => r.path)
              .slice(0, 5)
              .join(", ")}`,
            metadata: {
              current_value: `"${title}"`,
              location: "Site-wide — multiple pages share this <title>",
              evidence:
                "Pages sharing this title:\n" +
                routes
                  .map((r, i) => `${i + 1}. ${r.path}`)
                  .slice(0, 10)
                  .join("\n") +
                (routes.length > 10 ? `\n…and ${routes.length - 10} more` : ""),
            },
          }
        )
      );
    }
  }
  for (const [desc, routes] of byDesc) {
    if (routes.length > 1) {
      out.push(
        buildIssue(
          siteBase,
          {
            category: "Meta Tags",
            rule: "duplicate-description",
            severity: "warn",
            title: `Duplicate meta description on ${routes.length} pages`,
            detail: `"${desc.slice(0, 80)}" → ${routes
              .map((r) => r.path)
              .slice(0, 5)
              .join(", ")}`,
            metadata: {
              current_value: `"${desc}"`,
              location: "Site-wide — multiple pages share this description",
              evidence:
                "Pages sharing this description:\n" +
                routes
                  .map((r, i) => `${i + 1}. ${r.path}`)
                  .slice(0, 10)
                  .join("\n") +
                (routes.length > 10 ? `\n…and ${routes.length - 10} more` : ""),
            },
          }
        )
      );
    }
  }
  return out;
}

// ---------- scoring --------------------------------------------------------

function score(issues: IssueInput[]): { score: number; summary: Record<string, number> } {
  const counts: Record<string, number> = { pass: 0, warn: 0, fail: 0, info: 0, manual: 0 };
  for (const i of issues) counts[i.severity] = (counts[i.severity] ?? 0) + 1;

  const judged = counts.pass + counts.warn + counts.fail;
  if (judged === 0) return { score: 0, summary: counts };
  // pass = 1, warn = 0.5, fail = 0 — ignore info/manual
  const raw = (counts.pass + 0.5 * counts.warn) / judged;
  return { score: Math.round(raw * 100), summary: counts };
}

// ---------- audit runner ---------------------------------------------------

export async function runSeoAudit(
  website: Website,
  routes: Route[],
  opts: { environment?: SeoEnvironment; targetUrl?: string } = {}
): Promise<string> {
  const environment: SeoEnvironment = opts.environment ?? "live";
  // Resolve the URL we're actually auditing. If caller supplied one use it;
  // otherwise pick staging_url for staging, base_url for live.
  const resolvedTargetUrl =
    opts.targetUrl ??
    (environment === "staging"
      ? website.staging_url ?? website.base_url
      : website.base_url);

  // Virtual website with base_url swapped to the target. Every downstream
  // check reads `website.base_url` — this is the single point of change that
  // redirects the whole audit at the staging host.
  const effectiveWebsite: Website = {
    ...website,
    base_url: resolvedTargetUrl,
  };

  const audit = await createSeoAudit({
    websiteId: website.id,
    environment,
    targetUrl: resolvedTargetUrl,
  });

  const auditId = audit.id;
  const targetRoutes = routes.slice(0, MAX_PAGES_PER_AUDIT);
  const collected: {
    route: Route;
    title: string | null;
    description: string | null;
  }[] = [];
  const categorySnapshots: Array<{
    path: string;
    url: string;
    productCount: number;
  }> = [];
  const navSnapshots: NavSnapshot[] = [];
  const allIssues: IssueInput[] = [];

  try {
    // Site-level
    const siteIssues = await runSiteLevelChecks(
      effectiveWebsite,
      auditId,
      environment
    );
    allIssues.push(...siteIssues);

    // DNS checks (A/CNAME/MX/SPF/DMARC). Runs against the effective hostname
    // — for staging audits that means the staging host. Each check is
    // individually guarded and bounded by a 5s timeout.
    try {
      const dnsIssues = await runDnsChecks(auditId, effectiveWebsite, environment);
      allIssues.push(...dnsIssues);
    } catch (e) {
      console.error("[seo] DNS checks crashed", e);
    }

    // Per-route with bounded concurrency
    let i = 0;
    async function worker() {
      while (i < targetRoutes.length) {
        const idx = i++;
        const route = targetRoutes[idx];
        try {
          const r = await runRouteChecks(
            effectiveWebsite,
            route,
            auditId,
            environment
          );
          allIssues.push(...r.issues);
          collected.push({ route, title: r.title, description: r.description });
          if (r.categorySnapshot) categorySnapshots.push(r.categorySnapshot);
          navSnapshots.push(r.navSnapshot);
        } catch (e) {
          console.error("[seo] route check failed", route.path, e);
        }
      }
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));

    // ─── Go-Live Checklist: nav-consistency ────────────────────────────────
    // Compare every route's primary + footer link counts against the
    // homepage baseline. Pages that drift by more than 30% (or at least
    // 2 links absolute) are flagged — most often a template bug where a
    // specific page type uses a different layout.
    if (navSnapshots.length >= 3) {
      // Find a baseline — prefer the homepage ("/"), else the first route.
      const homepage =
        navSnapshots.find((s) => s.path === "/" || s.path === "") ??
        navSnapshots[0];
      const tolerance = (n: number) => Math.max(2, Math.ceil(n * 0.3));
      const primaryTol = tolerance(homepage.primaryLinkCount);
      const footerTol = tolerance(homepage.footerLinkCount);

      const outliers = navSnapshots
        .filter((s) => s.path !== homepage.path)
        .filter((s) => {
          const dPri = Math.abs(s.primaryLinkCount - homepage.primaryLinkCount);
          const dFoot = Math.abs(s.footerLinkCount - homepage.footerLinkCount);
          return dPri > primaryTol || dFoot > footerTol;
        });

      const siteBase: IssueBase = {
        audit_id: auditId,
        website_id: website.id,
        route_id: null,
        env: environment,
      };

      // Special case: every page has zero nav links — likely a JS-rendered
      // SPA that cheerio can't see. Flag as info, not warn.
      const allEmpty = navSnapshots.every(
        (s) => s.primaryLinkCount === 0 && s.footerLinkCount === 0
      );

      let severity: SeoSeverity;
      let title: string;
      let evidence: string | null = null;
      if (allEmpty) {
        severity = "info";
        title = "Navigation not visible to the crawler";
      } else if (outliers.length === 0) {
        severity = "pass";
        title = `Navigation is consistent across ${navSnapshots.length} pages`;
      } else if (outliers.length > navSnapshots.length / 3) {
        severity = "fail";
        title = `Navigation differs significantly on ${outliers.length} of ${navSnapshots.length} pages`;
        evidence = outliers
          .slice(0, 10)
          .map(
            (s) =>
              `${s.path} — primary ${s.primaryLinkCount}, footer ${s.footerLinkCount}`
          )
          .join("\n");
      } else {
        severity = "warn";
        title = `Navigation differs on ${outliers.length} of ${navSnapshots.length} pages`;
        evidence = outliers
          .slice(0, 10)
          .map(
            (s) =>
              `${s.path} — primary ${s.primaryLinkCount}, footer ${s.footerLinkCount}`
          )
          .join("\n");
      }

      allIssues.push(
        buildIssue(siteBase, {
          category: "Go-Live Checklist",
          rule: "nav-consistency",
          severity,
          title,
          detail:
            outliers.length > 0
              ? outliers
                  .slice(0, 3)
                  .map((s) => s.path)
                  .join(", ")
              : null,
          metadata: {
            current_value: `Homepage baseline: primary ${homepage.primaryLinkCount}, footer ${homepage.footerLinkCount} · ${outliers.length} of ${navSnapshots.length} pages outside ±${Math.round(30)}% tolerance`,
            expected_value:
              "Same primary nav + footer link counts on every page (within ±30% or 2 links)",
            evidence,
          },
        })
      );
    }

    // ─── Go-Live Checklist: category-product-count ─────────────────────────
    // Only meaningful when we actually identified ≥1 category page. A site
    // with no matching pages (either because the default regex didn't match
    // or because the site has no category URL structure) gets no emission.
    if (categorySnapshots.length > 0) {
      const minProducts =
        website.min_products_per_category ?? DEFAULT_MIN_PRODUCTS_PER_CATEGORY;
      const thin = categorySnapshots.filter(
        (c) => c.productCount < minProducts
      );
      const empty = thin.filter((c) => c.productCount === 0);
      let severity: SeoSeverity;
      if (empty.length > 0) severity = "fail";
      else if (thin.length > 0) severity = "warn";
      else severity = "pass";

      const siteBase: IssueBase = {
        audit_id: auditId,
        website_id: website.id,
        route_id: null,
        env: environment,
      };

      const title =
        severity === "pass"
          ? `All ${categorySnapshots.length} category page(s) have ≥${minProducts} products`
          : severity === "fail"
            ? `${empty.length} empty + ${thin.length - empty.length} thin category page(s)`
            : `${thin.length} of ${categorySnapshots.length} category page(s) have <${minProducts} products`;

      const evidence =
        thin.length > 0
          ? thin
              .slice(0, 20)
              .map((c) => `${c.path} — ${c.productCount} product(s)`)
              .join("\n")
          : categorySnapshots
              .slice(0, 5)
              .map((c) => `${c.path} — ${c.productCount} product(s)`)
              .join("\n");

      allIssues.push(
        buildIssue(siteBase, {
          category: "Go-Live Checklist",
          rule: "category-product-count",
          severity,
          title,
          detail: thin.length > 0
            ? thin.slice(0, 3).map((c) => `${c.path} (${c.productCount})`).join(", ")
            : null,
          metadata: {
            current_value: `${categorySnapshots.length} category page(s) scanned · ${thin.length} below threshold · ${empty.length} empty`,
            expected_value: `Every category page links to ≥${minProducts} products`,
            evidence,
          },
        })
      );
    }

    // ─── Go-Live Checklist: old-URL redirects ──────────────────────────────
    // No-op when the site's redirect_map is empty.
    try {
      const redirectIssues = await runRedirectChecks(
        auditId,
        website, // uses website.base_url (live), not effectiveWebsite — old URLs
                 // are on the live domain even when auditing staging
        environment
      );
      allIssues.push(...redirectIssues);
    } catch (e) {
      console.error("[seo] redirect checks crashed", e);
    }

    // Cross-route duplicates
    allIssues.push(
      ...crossRouteChecks(auditId, website.id, collected, environment)
    );

    // Advanced programmatic checks — directory structure, spelling, footer,
    // W3C validation, broken links, PageSpeed Insights. Each is individually
    // guarded; one failure doesn't break the audit.
    try {
      const advanced = await runAdvancedChecks({
        auditId,
        website: effectiveWebsite,
        routes: targetRoutes,
        titles: collected.map((c) => ({ path: c.route.path, title: c.title })),
        environment,
      });
      allIssues.push(...advanced);
    } catch (e) {
      console.error("[seo] advanced checks crashed", e);
    }

    // Static manual checklist items — only things that truly need humans /
    // real browsers (browser compatibility). Everything else is automated.
    allIssues.push(...manualChecklistItems(auditId, website.id, environment));

    // Persist — backend-aware via services/seoData.
    await insertSeoIssues(allIssues);

    const { score: pct, summary } = score(allIssues);
    await markSeoAuditDone(auditId, {
      pages_scanned: targetRoutes.length,
      score: pct,
      summary: summary as Record<string, unknown> | null,
    });
  } catch (e: unknown) {
    const msg =
      e instanceof Error ? e.message : (e as { message?: string })?.message ?? "audit failed";
    await markSeoAuditFailed(auditId, msg);
    throw e;
  }

  return auditId;
}

// ---------- read helpers ---------------------------------------------------
// Thin re-exports of the backend-aware seoData service. Callers no
// longer pass an `sb` client; the USE_MSSQL flag picks the impl.

export async function getLatestAudit(websiteId: string) {
  return _getLatestAudit(websiteId);
}

/** Return the most recent `limit` audits for a site, newest first. */
export async function listRecentAudits(websiteId: string, limit = 3) {
  return _listRecentAudits(websiteId, limit);
}

export async function getAuditById(auditId: string) {
  return _getAuditById(auditId);
}

export async function getIssuesForAudit(auditId: string): Promise<SeoIssue[]> {
  return _getIssuesForAudit(auditId);
}
