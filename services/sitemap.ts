/**
 * Sitemap fetching and parsing.
 *
 * Supports both:
 *   - <urlset>   — the regular list of URLs
 *   - <sitemapindex> — an index pointing to nested sitemaps (recursed)
 *
 * We parse with a regex on <loc> tags (sitemap XML is simple enough that
 * this is reliable, and avoids pulling in a full XML parser dependency).
 *
 * Returns a list of absolute URLs limited to the same host as the input
 * base URL. Relative paths are normalized against the base URL.
 */

const FETCH_TIMEOUT_MS = 15_000;
const MAX_URLS = 500;           // hard cap — we won't monitor more than this
const MAX_SITEMAP_DEPTH = 3;    // defend against recursive loops

export interface SitemapResult {
  sitemapUrl: string;
  paths: string[];          // paths relative to the base URL, deduplicated
  total: number;            // number of URLs discovered
  truncated: boolean;       // true if we hit MAX_URLS
  /** ETag header from the root sitemap response (used for next If-None-Match). */
  etag?: string | null;
  /** Last-Modified header from the root sitemap response. */
  lastModified?: string | null;
  /** Set when the conditional GET returned 304 — caller should skip diffing. */
  notModified?: boolean;
}

interface FetchTextResult {
  body: string | null;
  etag: string | null;
  lastModified: string | null;
  status: number;
}

/**
 * Fetch text with a timeout + optional conditional-GET headers.
 *
 * The auto-sync flow passes `etag` / `lastModified` from the previous run;
 * if the sitemap hasn't changed the server returns 304 and we skip parsing
 * entirely (huge win for sitemaps with thousands of URLs polled every 6h).
 */
async function fetchText(
  url: string,
  conditional?: { etag?: string | null; lastModified?: string | null }
): Promise<FetchTextResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const headers: Record<string, string> = {
    "user-agent": "MonitoringSystemBot/1.0 (+sitemap sync)",
  };
  if (conditional?.etag) headers["if-none-match"] = conditional.etag;
  if (conditional?.lastModified)
    headers["if-modified-since"] = conditional.lastModified;
  try {
    const res = await fetch(url, {
      redirect: "follow",
      signal: controller.signal,
      headers,
      cache: "no-store",
    });
    const etag = res.headers.get("etag");
    const lastModified = res.headers.get("last-modified");
    if (res.status === 304) {
      return { body: null, etag, lastModified, status: 304 };
    }
    if (!res.ok) {
      return { body: null, etag, lastModified, status: res.status };
    }
    return {
      body: await res.text(),
      etag,
      lastModified,
      status: res.status,
    };
  } catch {
    return { body: null, etag: null, lastModified: null, status: 0 };
  } finally {
    clearTimeout(timeout);
  }
}

function extractLocs(xml: string): string[] {
  const out: string[] = [];
  // Non-greedy match on <loc>...</loc>, case-insensitive, tolerating whitespace.
  const re = /<loc>\s*([^<]+?)\s*<\/loc>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const loc = m[1].trim();
    if (loc) out.push(loc);
  }
  return out;
}

function sameHost(a: URL, b: URL) {
  return a.host.toLowerCase() === b.host.toLowerCase();
}

/* The previous hardcoded `isMalformedPath` check (filtering '//' URLs)
 * has been superseded by the user-managed exclusion rules in
 * dbo.hwm_exclusion_rules (migration 014). The `//` rule is now a regular
 * row in that table — seeded by scripts/seed-default-exclusion-rules.ts
 * — so the user can inspect it, see match activity in the dashboard,
 * and add or remove similar patterns through the UI. */

/**
 * Recursively collect URLs from a sitemap, following sitemap-index entries.
 * Only URLs matching `baseHost` are returned. Nested sitemaps are NOT
 * conditional-fetched (the parent's ETag is the change signal that matters).
 */
async function collectUrls(
  sitemapUrl: string,
  base: URL,
  seen: Set<string>,
  depth: number
): Promise<string[]> {
  if (depth > MAX_SITEMAP_DEPTH) return [];
  if (seen.has(sitemapUrl)) return [];
  seen.add(sitemapUrl);

  const { body: xml } = await fetchText(sitemapUrl);
  if (!xml) return [];

  const locs = extractLocs(xml);
  if (locs.length === 0) return [];

  const isIndex = /<sitemapindex[\s>]/i.test(xml);

  if (isIndex) {
    const nested = await Promise.all(
      locs.map((child) => collectUrls(child, base, seen, depth + 1))
    );
    return nested.flat();
  }

  const urls: string[] = [];
  for (const loc of locs) {
    try {
      const u = new URL(loc, base);
      if (sameHost(u, base)) urls.push(u.toString());
    } catch {
      // skip malformed URLs
    }
  }
  return urls;
}

/**
 * Given a site's base URL, discover its sitemap and return the list of
 * paths (relative to the base URL) to monitor.
 *
 * If `sitemapUrl` is omitted, defaults to `${base}/sitemap.xml`.
 *
 * `conditional` lets the auto-sync flow pass the ETag / Last-Modified from
 * the previous run. When the server replies 304 we return early with
 * `notModified: true` and an empty `paths` array — callers should NOT
 * treat that as "the site has zero pages now", they should check the flag
 * and skip route reconciliation.
 */
export async function fetchSitemapPaths(
  baseUrl: string,
  sitemapUrl?: string,
  conditional?: { etag?: string | null; lastModified?: string | null }
): Promise<SitemapResult> {
  const base = new URL(baseUrl);
  const target = sitemapUrl ?? new URL("/sitemap.xml", base).toString();

  // Conditional probe of the root sitemap. If 304 we short-circuit; nested
  // sitemaps aren't refetched because their parent index didn't change.
  const root = await fetchText(target, conditional);
  if (root.status === 304) {
    return {
      sitemapUrl: target,
      paths: [],
      total: 0,
      truncated: false,
      etag: root.etag ?? conditional?.etag ?? null,
      lastModified: root.lastModified ?? conditional?.lastModified ?? null,
      notModified: true,
    };
  }
  if (!root.body) {
    return {
      sitemapUrl: target,
      paths: [],
      total: 0,
      truncated: false,
      etag: root.etag,
      lastModified: root.lastModified,
      notModified: false,
    };
  }

  const seen = new Set<string>();
  seen.add(target);

  const isIndex = /<sitemapindex[\s>]/i.test(root.body);
  const rootLocs = extractLocs(root.body);

  let urls: string[] = [];
  if (isIndex) {
    const nested = await Promise.all(
      rootLocs.map((child) => collectUrls(child, base, seen, 1))
    );
    urls = nested.flat();
  } else {
    for (const loc of rootLocs) {
      try {
        const u = new URL(loc, base);
        if (sameHost(u, base)) urls.push(u.toString());
      } catch {
        /* skip malformed */
      }
    }
  }

  const paths = new Set<string>();
  paths.add("/"); // always include the root
  for (const u of urls) {
    try {
      const parsed = new URL(u);
      // Keep pathname + search, drop hash. Normalize "" → "/".
      const p = (parsed.pathname || "/") + (parsed.search || "");
      paths.add(p);
    } catch {
      /* skip */
    }
  }
  // Exclusion filtering is now applied by the callers via
  // services/exclusionRules.ts::filterPathsByRules — that gives the
  // dashboard's "Last 10 excluded" panel visibility into every drop.

  const list = Array.from(paths).sort((a, b) => a.localeCompare(b));
  const truncated = list.length > MAX_URLS;
  return {
    sitemapUrl: target,
    paths: truncated ? list.slice(0, MAX_URLS) : list,
    total: list.length,
    truncated,
    etag: root.etag,
    lastModified: root.lastModified,
    notModified: false,
  };
}
