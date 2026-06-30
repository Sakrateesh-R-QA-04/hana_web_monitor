/**
 * Free programmatic checks that replace the "manual" checklist items.
 *
 * Implemented here (no API keys needed):
 *   - directory-structure  → analyse route paths
 *   - spelling             → scan URL paths + titles for common misspellings
 *   - footer               → cheerio scan on homepage (<footer>, common links)
 *   - w3c-validation       → POST homepage HTML to validator.w3.org/nu
 *   - broken-links         → HEAD requests on a sample of internal links
 *   - pagespeed-desktop    → Google PageSpeed Insights v5 (no key for low volume)
 *   - pagespeed-mobile     → same, strategy=mobile
 *
 * Anything below is wrapped in individual try/catch blocks — failing one
 * check never aborts the others.
 */
import * as cheerio from "cheerio";
import type {
  Route,
  SeoEnvironment,
  SeoIssueMetadata,
  SeoSeverity,
  Website,
} from "@/types/database";
import { guideForRule } from "@/services/seoRuleCatalog";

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
 * Staging-only severity downgrades. Mirrors the map in `services/seo.ts`;
 * kept local here so advanced checks don't need a circular import. The list
 * is intentionally short — only the rules that would be constant false
 * positives on a non-indexed staging environment.
 */
const STAGING_SEVERITY_OVERRIDES: Record<string, SeoSeverity> = {
  "pagespeed-mobile": "info",      // staging perf is not prod perf
  "pagespeed-desktop": "info",
  "w3c-validation": "info",        // validator.w3.org often can't reach internal staging
  "broken-links": "info",          // internal-only URLs may fail to resolve
};

const FETCH_TIMEOUT_MS = 15_000;
const PSI_TIMEOUT_MS = 90_000;
const W3C_TIMEOUT_MS = 30_000;
const BROKEN_LINK_LIMIT = 25; // sample first N links on homepage
const BROKEN_LINK_CONCURRENCY = 5;

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      redirect: "follow",
      signal: controller.signal,
      cache: "no-store",
      headers: {
        "user-agent": "MonitoringSystemBot/1.0 (+SEO audit)",
        ...(init.headers ?? {}),
      },
      ...init,
    });
  } finally {
    clearTimeout(timeout);
  }
}

type IssueFields = Omit<IssueInput, "audit_id" | "website_id" | "metadata"> & {
  metadata?: SeoIssueMetadata | null;
};

function makeIssue(
  auditId: string,
  websiteId: string,
  fields: IssueFields,
  env: SeoEnvironment = "live"
): IssueInput {
  const guide = guideForRule(fields.rule);
  const perIssue = fields.metadata ?? {};
  const merged: SeoIssueMetadata = {
    current_value: perIssue.current_value ?? null,
    expected_value: perIssue.expected_value ?? guide.expected ?? null,
    location: perIssue.location ?? guide.where ?? null,
    evidence: perIssue.evidence ?? null,
    fix: perIssue.fix ?? guide.fix ?? null,
    why: perIssue.why ?? guide.why ?? null,
    reference_url: perIssue.reference_url ?? guide.reference_url ?? null,
  };
  const hasAnyContent = Object.values(merged).some(
    (v) => v !== null && v !== undefined && v !== ""
  );
  const severity =
    env === "staging"
      ? STAGING_SEVERITY_OVERRIDES[fields.rule] ?? fields.severity
      : fields.severity;
  return {
    audit_id: auditId,
    website_id: websiteId,
    route_id: fields.route_id,
    category: fields.category,
    rule: fields.rule,
    severity,
    title: fields.title,
    detail: fields.detail,
    metadata: hasAnyContent ? merged : null,
  };
}

function snippet(s: string | null | undefined, max = 240): string | null {
  if (!s) return null;
  const clean = s.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, max - 1) + "…";
}

// ---------- 1. Directory structure -----------------------------------------

export function evaluateDirectoryStructure(
  auditId: string,
  website: Website,
  routes: Route[],
  env: SeoEnvironment = "live"
): IssueInput {
  const common = {
    audit_id: auditId,
    website_id: website.id,
    route_id: null,
    category: "Navigation",
    rule: "directory-structure",
  };

  // Count top-level directory segments.
  const topSegments = new Map<string, number>();
  for (const r of routes) {
    const seg = r.path.split("/").filter(Boolean)[0] ?? "(root)";
    topSegments.set(seg, (topSegments.get(seg) ?? 0) + 1);
  }
  const segmentCount = topSegments.size;
  const totalRoutes = routes.length;

  // Heuristic:
  //   - small sites (< 10 routes): any shape is fine
  //   - medium+: want reasonable grouping — ≥50% of routes should fall under
  //     the top 5 directories, OR the total number of top-level dirs should
  //     be manageable (≤15) for a 20+ route site.
  let severity: SeoSeverity = "pass";
  let title = "Directory structure looks organised";
  let detail: string | null = null;
  let metadata: SeoIssueMetadata | null = null;

  const topList = [...topSegments.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([k, v]) => `/${k}/ (${v})`)
    .join(", ");

  if (totalRoutes >= 20) {
    const topFive = [...topSegments.values()]
      .sort((a, b) => b - a)
      .slice(0, 5)
      .reduce((a, b) => a + b, 0);
    const topFiveRatio = topFive / totalRoutes;
    const sprawl = segmentCount / totalRoutes;

    if (segmentCount > 15 && topFiveRatio < 0.5) {
      severity = "warn";
      title = `Sprawling directory structure — ${segmentCount} top-level dirs for ${totalRoutes} routes`;
      detail = `Top-5 dirs only cover ${Math.round(topFiveRatio * 100)}% of routes. Consider grouping under fewer sections.`;
      metadata = {
        current_value: `${segmentCount} top-level directories across ${totalRoutes} routes; top-5 dirs cover only ${Math.round(topFiveRatio * 100)}%`,
        expected_value: "A logical hierarchy where a small number of top-level dirs cover most routes (≥50%)",
        evidence: `Most populated dirs: ${topList}`,
      };
    } else if (sprawl > 0.6) {
      severity = "warn";
      title = `Most routes live at root — thin groupings for ${totalRoutes} routes`;
      detail = `${segmentCount} distinct top-level dirs. Consider a type-based layout like /blog/…, /products/…`;
      metadata = {
        current_value: `${segmentCount} top-level dirs for ${totalRoutes} routes (ratio ${sprawl.toFixed(2)}) — content is flat, not grouped`,
        expected_value: "Type-based grouping such as /blog/…, /products/…, /docs/…",
        evidence: `Top-level dirs: ${topList}`,
      };
    } else {
      detail = `${segmentCount} top-level dirs. Most populated: ${topList}`;
      metadata = {
        current_value: `${segmentCount} top-level dirs; top-5 cover ${Math.round(topFiveRatio * 100)}% of ${totalRoutes} routes`,
        evidence: `Most populated: ${topList}`,
      };
    }
  }

  return makeIssue(auditId, website.id, {
    ...common,
    route_id: null,
    severity,
    title,
    detail,
    metadata,
  }, env);
}

// ---------- 2. Spelling -----------------------------------------------------

const COMMON_MISSPELLINGS: Array<[RegExp, string]> = [
  [/\b(recieve|recieved|recieving)\b/i, "receive"],
  [/\b(seperate|seperated|seperation)\b/i, "separate"],
  [/\b(occured|occurence|occurances?)\b/i, "occurred/occurrence"],
  [/\b(accomodate|acommodate|accomadate)\b/i, "accommodate"],
  [/\b(neccessary|neccesary|necesary)\b/i, "necessary"],
  [/\b(definately|definatly)\b/i, "definitely"],
  [/\b(tommorrow|tomorow)\b/i, "tomorrow"],
  [/\b(calender)\b/i, "calendar"],
  [/\b(managment)\b/i, "management"],
  [/\b(succesful|sucessful|successfull)\b/i, "successful"],
  [/\b(refered)\b/i, "referred"],
  [/\b(beleive|beleived)\b/i, "believe/believed"],
  [/\b(begining)\b/i, "beginning"],
  [/\b(adress)\b/i, "address"],
  [/\b(untill)\b/i, "until"],
  [/\b(wich)\b/i, "which"],
  [/\b(experiance)\b/i, "experience"],
  [/\b(enviroment)\b/i, "environment"],
  [/\b(acheive|acheived|acheivement)\b/i, "achieve/achievement"],
  [/\b(lenght)\b/i, "length"],
  [/\b(maintainance|maintanance)\b/i, "maintenance"],
  [/\b(priviledge)\b/i, "privilege"],
  [/\b(teh|adn)\b/i, "the/and"],
];

export function evaluateSpelling(
  auditId: string,
  website: Website,
  routes: Route[],
  titles: Array<{ path: string; title: string | null }>,
  env: SeoEnvironment = "live"
): IssueInput {
  const findings: string[] = [];

  for (const r of routes) {
    // Normalise path: strip punctuation, convert hyphens/underscores to spaces
    const words = r.path.replace(/[-_/]/g, " ");
    for (const [re, suggest] of COMMON_MISSPELLINGS) {
      const m = words.match(re);
      if (m) findings.push(`URL "${r.path}" → "${m[0]}" (try "${suggest}")`);
    }
  }
  for (const t of titles) {
    if (!t.title) continue;
    for (const [re, suggest] of COMMON_MISSPELLINGS) {
      const m = t.title.match(re);
      if (m) findings.push(`Title "${t.path}" → "${m[0]}" (try "${suggest}")`);
    }
  }

  if (findings.length === 0) {
    return makeIssue(auditId, website.id, {
      route_id: null,
      category: "URL Structure",
      rule: "spelling",
      severity: "pass",
      title: "No common misspellings detected in URLs or titles",
      detail: null,
    }, env);
  }
  return makeIssue(auditId, website.id, {
    route_id: null,
    category: "URL Structure",
    rule: "spelling",
    severity: "warn",
    title: `Possible misspellings in ${findings.length} place(s)`,
    detail: findings.slice(0, 5).join("; "),
    metadata: {
      current_value: `${findings.length} potential misspelling(s) found`,
      expected_value: "Correctly spelled words in URLs and <title> tags",
      evidence: snippet(findings.slice(0, 8).join(" | "), 400),
    },
  }, env);
}

// ---------- 3. Footer -------------------------------------------------------

export async function evaluateFooter(
  auditId: string,
  website: Website,
  env: SeoEnvironment = "live"
): Promise<IssueInput> {
  const base = website.base_url;
  const common = {
    audit_id: auditId,
    website_id: website.id,
    route_id: null,
    category: "Navigation",
    rule: "footer",
  };
  try {
    const res = await fetchWithTimeout(base);
    if (!res.ok) {
      return makeIssue(auditId, website.id, {
        ...common,
        severity: "warn",
        title: "Could not fetch homepage to evaluate footer",
        detail: `HTTP ${res.status}`,
        metadata: {
          current_value: `HTTP ${res.status} fetching ${base}`,
          location: base,
        },
      }, env);
    }
    const html = await res.text();
    const $ = cheerio.load(html);
    const footer = $("footer, [role='contentinfo'], #footer, .footer").first();
    if (footer.length === 0) {
      return makeIssue(auditId, website.id, {
        ...common,
        severity: "fail",
        title: "No <footer> element detected on homepage",
        detail: null,
        metadata: {
          current_value: "No <footer>, [role='contentinfo'], #footer, or .footer element found",
          expected_value: "A <footer> element containing navigation, Privacy, Terms, Contact, and Sitemap links",
          location: `${base} (document body)`,
        },
      }, env);
    }
    const links = footer.find("a[href]");
    const text = footer.text().toLowerCase();
    const commonItems = [
      "privacy",
      "terms",
      "about",
      "contact",
      "sitemap",
      "cookie",
    ];
    const present = commonItems.filter((k) => text.includes(k));
    const missing = commonItems.filter((k) => !text.includes(k));
    const linkHrefs: string[] = [];
    links.each((_, el) => {
      const h = $(el).attr("href");
      if (h) linkHrefs.push(h);
    });

    if (links.length < 3) {
      return makeIssue(auditId, website.id, {
        ...common,
        severity: "warn",
        title: `Footer has only ${links.length} link(s)`,
        detail: "Consider adding Privacy, Terms, Contact, Sitemap links.",
        metadata: {
          current_value: `${links.length} link(s) in footer`,
          expected_value: "At least 3–6 footer links incl. Privacy, Terms, Contact, Sitemap",
          location: `${base} <footer>`,
          evidence: linkHrefs.length ? snippet(linkHrefs.join(", "), 240) : null,
        },
      }, env);
    }
    if (present.length < 2) {
      return makeIssue(auditId, website.id, {
        ...common,
        severity: "warn",
        title: `Footer found (${links.length} links) but missing common items`,
        detail: `Present: ${present.join(", ") || "none"}. Expected any of: ${commonItems.join(", ")}.`,
        metadata: {
          current_value: `Footer has ${links.length} links; recognised items present: ${present.join(", ") || "none"}`,
          expected_value: `Include at least two of: ${commonItems.join(", ")}`,
          location: `${base} <footer>`,
          evidence: `Missing: ${missing.join(", ")}`,
        },
      }, env);
    }
    return makeIssue(auditId, website.id, {
      ...common,
      severity: "pass",
      title: `Footer has ${links.length} links incl. ${present.join(", ")}`,
      detail: null,
      metadata: {
        current_value: `${links.length} links; recognised items: ${present.join(", ")}`,
        location: `${base} <footer>`,
      },
    }, env);
  } catch (e: any) {
    return makeIssue(auditId, website.id, {
      ...common,
      severity: "warn",
      title: "Footer check failed",
      detail: e?.message ?? "unknown error",
      metadata: {
        current_value: e?.message ?? "unknown error",
        location: base,
      },
    }, env);
  }
}

// ---------- 4. W3C HTML validation -----------------------------------------

interface W3cMessage {
  type?: string; // "error" | "info" | "non-document-error"
  subType?: string;
  message?: string;
  lastLine?: number;
}
interface W3cResponse {
  messages?: W3cMessage[];
}

export async function evaluateW3c(
  auditId: string,
  website: Website,
  env: SeoEnvironment = "live"
): Promise<IssueInput> {
  const common = {
    audit_id: auditId,
    website_id: website.id,
    route_id: null,
    category: "Technical",
    rule: "w3c-validation",
  };
  try {
    const pageRes = await fetchWithTimeout(website.base_url);
    if (!pageRes.ok) {
      return makeIssue(auditId, website.id, {
        ...common,
        severity: "warn",
        title: "Could not fetch homepage for W3C validation",
        detail: `HTTP ${pageRes.status}`,
        metadata: {
          current_value: `HTTP ${pageRes.status} fetching ${website.base_url}`,
          location: website.base_url,
        },
      }, env);
    }
    const html = await pageRes.text();

    const w3cRes = await fetchWithTimeout(
      "https://validator.w3.org/nu/?out=json",
      {
        method: "POST",
        headers: { "content-type": "text/html; charset=utf-8" },
        body: html,
      },
      W3C_TIMEOUT_MS
    );
    if (!w3cRes.ok) {
      return makeIssue(auditId, website.id, {
        ...common,
        severity: "warn",
        title: "W3C validator returned an error",
        detail: `HTTP ${w3cRes.status}`,
        metadata: {
          current_value: `W3C validator responded with HTTP ${w3cRes.status}`,
          location: "https://validator.w3.org/nu/",
        },
      }, env);
    }
    const data = (await w3cRes.json()) as W3cResponse;
    const messages = data.messages ?? [];
    const errors = messages.filter((m) => m.type === "error");
    const warnings = messages.filter((m) => m.type === "info");

    if (errors.length === 0) {
      return makeIssue(auditId, website.id, {
        ...common,
        severity: "pass",
        title: `W3C validation passed${warnings.length ? ` (${warnings.length} info notices)` : ""}`,
        detail: null,
        metadata: {
          current_value: `0 errors, ${warnings.length} info notice(s)`,
          location: website.base_url,
        },
      }, env);
    }
    const sampleErrors = errors
      .slice(0, 3)
      .map(
        (e) =>
          `L${e.lastLine ?? "?"}: ${(e.message ?? "").slice(0, 120)}`
      )
      .join(" | ");
    const allErrorsSnippet = errors
      .slice(0, 10)
      .map((e) => `Line ${e.lastLine ?? "?"}: ${(e.message ?? "").slice(0, 160)}`)
      .join(" || ");
    return makeIssue(auditId, website.id, {
      ...common,
      severity: errors.length > 10 ? "fail" : "warn",
      title: `W3C validator found ${errors.length} error(s)`,
      detail: sampleErrors,
      metadata: {
        current_value: `${errors.length} HTML validation error(s), ${warnings.length} info notice(s)`,
        expected_value: "0 HTML validation errors — valid, well-formed HTML",
        location: `${website.base_url} (homepage HTML)`,
        evidence: snippet(allErrorsSnippet, 500),
      },
    }, env);
  } catch (e: any) {
    return makeIssue(auditId, website.id, {
      ...common,
      severity: "warn",
      title: "W3C validation check failed",
      detail: e?.message ?? "unknown error",
      metadata: {
        current_value: e?.message ?? "unknown error",
        location: website.base_url,
      },
    }, env);
  }
}

// ---------- 5. Broken links -------------------------------------------------

export async function evaluateBrokenLinks(
  auditId: string,
  website: Website,
  env: SeoEnvironment = "live"
): Promise<IssueInput> {
  const common = {
    audit_id: auditId,
    website_id: website.id,
    route_id: null,
    category: "Links",
    rule: "broken-links",
  };
  try {
    const baseHost = new URL(website.base_url).hostname.toLowerCase();
    const homepageRes = await fetchWithTimeout(website.base_url);
    if (!homepageRes.ok) {
      return makeIssue(auditId, website.id, {
        ...common,
        severity: "warn",
        title: "Could not fetch homepage to check links",
        detail: `HTTP ${homepageRes.status}`,
        metadata: {
          current_value: `HTTP ${homepageRes.status} fetching ${website.base_url}`,
          location: website.base_url,
        },
      }, env);
    }
    const html = await homepageRes.text();
    const $ = cheerio.load(html);

    const targets: string[] = [];
    const seen = new Set<string>();
    $("a[href]").each((_, el) => {
      const href = $(el).attr("href") ?? "";
      if (!href) return;
      try {
        const u = new URL(href, website.base_url);
        if (u.protocol !== "http:" && u.protocol !== "https:") return;
        if (u.hostname.toLowerCase() !== baseHost) return; // internal only
        u.hash = "";
        const canonical = u.toString();
        if (seen.has(canonical)) return;
        seen.add(canonical);
        targets.push(canonical);
      } catch {
        /* skip */
      }
    });

    const sampled = targets.slice(0, BROKEN_LINK_LIMIT);
    if (sampled.length === 0) {
      return makeIssue(auditId, website.id, {
        ...common,
        severity: "info",
        title: "No internal links found on homepage",
        detail: null,
        metadata: {
          current_value: "0 internal links found on homepage",
          expected_value: "Homepage should link to key internal pages (products, blog, about, contact)",
          location: website.base_url,
        },
      }, env);
    }

    const broken: Array<{ url: string; status: number | string }> = [];
    let i = 0;
    async function worker() {
      while (i < sampled.length) {
        const idx = i++;
        const url = sampled[idx];
        try {
          let res = await fetchWithTimeout(url, { method: "HEAD" });
          // Some servers refuse HEAD; fall back to GET.
          if (res.status === 405 || res.status === 501) {
            res = await fetchWithTimeout(url, { method: "GET" });
          }
          if (res.status >= 400) broken.push({ url, status: res.status });
        } catch (e: any) {
          broken.push({ url, status: e?.message ?? "error" });
        }
      }
    }
    await Promise.all(
      Array.from({ length: BROKEN_LINK_CONCURRENCY }, worker)
    );

    if (broken.length === 0) {
      return makeIssue(auditId, website.id, {
        ...common,
        severity: "pass",
        title: `All ${sampled.length} sampled internal links respond OK`,
        detail:
          targets.length > sampled.length
            ? `(sampled ${sampled.length} of ${targets.length})`
            : null,
        metadata: {
          current_value: `${sampled.length} internal link(s) sampled — all respond 2xx/3xx`,
          location: website.base_url,
        },
      }, env);
    }
    const brokenList = broken
      .slice(0, 10)
      .map((b) => `${b.status} ${b.url}`)
      .join(" || ");
    return makeIssue(auditId, website.id, {
      ...common,
      severity: "fail",
      title: `${broken.length} of ${sampled.length} homepage links return errors`,
      detail: broken
        .slice(0, 3)
        .map((b) => `${b.status} ${b.url}`)
        .join(" | "),
      metadata: {
        current_value: `${broken.length} broken link(s) out of ${sampled.length} sampled`,
        expected_value: "All internal links should return 2xx or 3xx",
        location: `Homepage links (${website.base_url})`,
        evidence: snippet(brokenList, 500),
      },
    }, env);
  } catch (e: any) {
    return makeIssue(auditId, website.id, {
      ...common,
      severity: "warn",
      title: "Broken-link check failed",
      detail: e?.message ?? "unknown error",
      metadata: {
        current_value: e?.message ?? "unknown error",
        location: website.base_url,
      },
    }, env);
  }
}

// ---------- 6. PageSpeed Insights ------------------------------------------

async function runPagespeed(
  auditId: string,
  website: Website,
  strategy: "mobile" | "desktop",
  env: SeoEnvironment = "live"
): Promise<IssueInput> {
  const common = {
    audit_id: auditId,
    website_id: website.id,
    route_id: null,
    category: "Performance",
    rule: strategy === "mobile" ? "pagespeed-mobile" : "pagespeed-desktop",
  };
  try {
    const params = new URLSearchParams({
      url: website.base_url,
      strategy,
      category: "performance",
    });
    // Optional key (raises rate limits). Public endpoint works without it.
    const apiKey = process.env.PAGESPEED_API_KEY;
    if (apiKey) params.set("key", apiKey);

    const psiUrl = `https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${params}`;
    const res = await fetchWithTimeout(psiUrl, {}, PSI_TIMEOUT_MS);
    if (!res.ok) {
      return makeIssue(auditId, website.id, {
        ...common,
        severity: "warn",
        title: `PageSpeed (${strategy}) returned HTTP ${res.status}`,
        detail: "Rate-limited? Set PAGESPEED_API_KEY in .env.local.",
        metadata: {
          current_value: `PSI API returned HTTP ${res.status}`,
          location: `https://pagespeed.web.dev/analysis?url=${encodeURIComponent(website.base_url)}`,
          fix: "If you are hitting rate limits, set PAGESPEED_API_KEY in .env.local. Otherwise rerun the audit.",
        },
      }, env);
    }
    const data = (await res.json()) as {
      lighthouseResult?: {
        categories?: Record<string, { score?: number | null }>;
        audits?: Record<string, { displayValue?: string; numericValue?: number; score?: number | null }>;
      };
    };
    const score = data.lighthouseResult?.categories?.performance?.score;
    const audits = data.lighthouseResult?.audits ?? {};
    const lcp = audits["largest-contentful-paint"]?.displayValue ?? null;
    const cls = audits["cumulative-layout-shift"]?.displayValue ?? null;
    const inp = audits["interaction-to-next-paint"]?.displayValue ??
      audits["experimental-interaction-to-next-paint"]?.displayValue ?? null;
    const fcp = audits["first-contentful-paint"]?.displayValue ?? null;
    const tbt = audits["total-blocking-time"]?.displayValue ?? null;
    const psiReportUrl = `https://pagespeed.web.dev/analysis?url=${encodeURIComponent(website.base_url)}&form_factor=${strategy}`;

    if (score == null) {
      return makeIssue(auditId, website.id, {
        ...common,
        severity: "warn",
        title: `PageSpeed (${strategy}) returned no score`,
        detail: null,
        metadata: {
          current_value: "PageSpeed Insights returned no performance score",
          location: psiReportUrl,
        },
      }, env);
    }
    const pct = Math.round(score * 100);
    const severity: SeoSeverity =
      pct >= 80 ? "pass" : pct >= 50 ? "warn" : "fail";
    const vitals = [
      lcp ? `LCP ${lcp}` : null,
      cls ? `CLS ${cls}` : null,
      inp ? `INP ${inp}` : null,
      fcp ? `FCP ${fcp}` : null,
      tbt ? `TBT ${tbt}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
    return makeIssue(auditId, website.id, {
      ...common,
      severity,
      title: `PageSpeed ${strategy}: ${pct}/100`,
      detail: vitals || null,
      metadata: {
        current_value: `Performance score ${pct}/100 (${strategy})`,
        expected_value: "≥90 = good, 50–89 = needs improvement, <50 = poor. Aim for LCP <2.5s, CLS <0.1, INP <200ms.",
        location: psiReportUrl,
        evidence: vitals || null,
        reference_url: psiReportUrl,
      },
    }, env);
  } catch (e: any) {
    return makeIssue(auditId, website.id, {
      ...common,
      severity: "warn",
      title: `PageSpeed (${strategy}) check failed`,
      detail: e?.message ?? "unknown error",
      metadata: {
        current_value: e?.message ?? "unknown error",
        location: website.base_url,
      },
    }, env);
  }
}

// ---------- Advanced-checks runner ------------------------------------------

export async function runAdvancedChecks(args: {
  auditId: string;
  website: Website;
  routes: Route[];
  titles: Array<{ path: string; title: string | null }>;
  environment?: SeoEnvironment;
}): Promise<IssueInput[]> {
  const { auditId, website, routes, titles } = args;
  const env: SeoEnvironment = args.environment ?? "live";

  // Cheap / synchronous checks
  const synchronous = [
    evaluateDirectoryStructure(auditId, website, routes, env),
    evaluateSpelling(auditId, website, routes, titles, env),
  ];

  // Network checks — run in parallel, each is individually guarded.
  const asyncResults = await Promise.allSettled([
    evaluateFooter(auditId, website, env),
    evaluateW3c(auditId, website, env),
    evaluateBrokenLinks(auditId, website, env),
    runPagespeed(auditId, website, "mobile", env),
    runPagespeed(auditId, website, "desktop", env),
  ]);

  const out: IssueInput[] = [...synchronous];
  for (const r of asyncResults) {
    if (r.status === "fulfilled") {
      out.push(r.value);
    } else {
      console.error("[seo/advanced] check crashed", r.reason);
    }
  }
  return out;
}
