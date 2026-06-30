/**
 * Static guidance per SEO rule, written for SEO engineers.
 *
 *   - `where` — default element/selector hint when the emitter doesn't supply
 *               a more specific one. Overridable per-issue.
 *   - `fix`   — plain-English, actionable remediation. The emitter can append
 *               specifics (the current value, target length, etc.).
 *   - `why`   — why this matters — ranking / indexation / CTR impact.
 *   - `reference_url` — canonical Google / web.dev / Moz doc for deeper reading.
 *
 * Emitters merge these defaults with issue-specific data (current_value,
 * evidence snippet, concrete selector). See `services/seo.ts` for usage.
 */

export type RuleGuide = {
  where?: string;
  fix?: string;
  why?: string;
  reference_url?: string;
  expected?: string;
};

export const RULE_GUIDE: Record<string, RuleGuide> = {
  // ─── Security ────────────────────────────────────────────────────────────
  https: {
    where: "Base URL / site-wide",
    expected: "https://",
    fix: "Move the site to HTTPS. Obtain a TLS cert (Let's Encrypt or a commercial CA), configure your server or CDN, and permanent-redirect (301) all HTTP traffic to HTTPS. Update internal links, sitemap, and canonical tags to use https://.",
    why: "HTTPS is a confirmed Google ranking signal and is required for many browser features (HTTP/2, service workers). Pages served over HTTP show a 'Not Secure' warning in Chrome.",
    reference_url: "https://developers.google.com/search/docs/crawling-indexing/site-move-with-url-changes",
  },

  // ─── Crawlability / Indexing ─────────────────────────────────────────────
  "robots-txt": {
    where: "/robots.txt",
    expected: "HTTP 200 with at least one User-agent block",
    fix: "Create /robots.txt at the document root. At minimum include:\nUser-agent: *\nAllow: /\nSitemap: https://yourdomain.com/sitemap.xml",
    why: "Crawlers fetch /robots.txt before anything else. A missing or broken file doesn't stop crawling but you lose the ability to control it and point them at your sitemap.",
    reference_url: "https://developers.google.com/search/docs/crawling-indexing/robots/create-robots-txt",
  },
  "sitemap-in-robots": {
    where: "/robots.txt",
    fix: "Add a `Sitemap: https://yourdomain.com/sitemap.xml` directive to robots.txt so search engines discover the sitemap without guessing.",
    why: "Google uses the Sitemap directive in robots.txt as one of several discovery methods. Without it you must rely on Search Console submission or linking from crawled pages.",
    reference_url: "https://developers.google.com/search/docs/crawling-indexing/sitemaps/overview",
  },
  "robots-disallow-all": {
    where: "/robots.txt",
    fix: "Remove `Disallow: /` for `User-agent: *` (or at minimum allow Googlebot). Check you didn't ship a staging robots.txt to production.",
    why: "Disallow: / for all user agents blocks every crawler from every page. This is catastrophic — the site will be entirely de-indexed within days.",
    reference_url: "https://developers.google.com/search/docs/crawling-indexing/robots/robots_txt",
  },
  "sitemap-present": {
    where: "/sitemap.xml",
    expected: "HTTP 200 XML sitemap listing all indexable URLs",
    fix: "Generate /sitemap.xml (or sitemap index) listing every canonical, indexable URL with its <lastmod>. Submit it in Google Search Console and reference it from robots.txt.",
    why: "Sitemaps speed up discovery of new and updated pages and give Google hints about freshness and priority. Essential for large, deep, or JS-heavy sites.",
    reference_url: "https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap",
  },
  "custom-404": {
    where: "/some-missing-page (or similar non-existent URL)",
    expected: "HTTP 404 status + branded error page with navigation",
    fix: "Serve a branded 404 page that returns a real 404 HTTP status (not 200 'soft 404'). Include navigation back to your main sections and a search box so visitors stay on the site.",
    why: "Soft 404s (200 OK body that says 'not found') confuse Google and waste crawl budget on non-existent URLs. A clean 404 signals removal and conserves budget.",
    reference_url: "https://developers.google.com/search/docs/crawling-indexing/http-network-errors#soft-404-errors",
  },
  "www-vs-apex": {
    where: "https://yourdomain.com vs https://www.yourdomain.com",
    expected: "One hostname resolves, the other 301-redirects to it",
    fix: "Pick one canonical host (with or without www) and 301-redirect the other to it at the DNS/CDN/server layer. Update canonical tags, internal links, and sitemap to match.",
    why: "When both www and apex serve the same content without redirecting, Google treats them as duplicate and can split ranking signals between them.",
  },
  "page-reachable": {
    where: "Route URL",
    fix: "Investigate why this page returns a non-2xx status. Common causes: misconfigured redirect chain, broken app route, CDN edge rule, auth wall blocking crawlers.",
    why: "Pages that aren't reachable to Googlebot can't be indexed. Broken routes found in a sitemap are reported as errors in Search Console.",
  },

  // ─── Meta Tags ───────────────────────────────────────────────────────────
  "missing-title": {
    where: "<head> → <title>",
    expected: "A unique, descriptive <title> 30–70 characters long",
    fix: "Add a <title> tag inside <head>. Write a unique title per page: include the primary keyword near the start, the page's specific subject, and (optionally) the brand. Keep it under ~60 characters to avoid truncation in SERPs.",
    why: "The <title> is the single biggest on-page SEO lever. It's shown as the clickable blue link in search results — missing titles kill CTR and Google may replace them with whatever text it guesses.",
    reference_url: "https://developers.google.com/search/docs/appearance/title-link",
  },
  "title-present": {
    where: "<head> → <title>",
    why: "Title tag is present — good. Verify it's unique per page and under ~60 chars.",
  },
  "title-length": {
    where: "<head> → <title>",
    expected: "30–70 characters (sweet spot ~50–60)",
    fix: "Rewrite the <title> to fall between 30–70 characters. If too short, add the primary keyword or brand. If too long, drop stopwords and move the brand to the end — SERPs truncate around 580px (~60 chars).",
    why: "Too-short titles don't convey enough info; too-long titles get truncated with an ellipsis, cutting off your keyword and hurting CTR.",
    reference_url: "https://developers.google.com/search/docs/appearance/title-link",
  },
  "missing-description": {
    where: "<head> → <meta name=\"description\">",
    expected: "A 70–170 character summary of the page",
    fix: "Add <meta name=\"description\" content=\"...\"> inside <head>. Write a unique, compelling summary per page (70–170 chars) that includes the primary keyword and a clear value proposition. This is the snippet Google shows under your title in SERPs.",
    why: "Meta descriptions don't affect ranking directly but drive CTR, which correlates with ranking. Missing descriptions force Google to auto-generate one from page text, which is rarely optimal.",
    reference_url: "https://developers.google.com/search/docs/appearance/snippet",
  },
  "description-length": {
    where: "<head> → <meta name=\"description\">",
    expected: "70–170 characters",
    fix: "Rewrite the meta description to fall between 70–170 characters. Short descriptions waste SERP real estate; long ones truncate around 155–160 chars on desktop.",
    why: "Truncated descriptions cut off mid-sentence and lose the call-to-action. Too-short descriptions look thin and unprofessional.",
  },
  "description-present": { where: "<head> → <meta name=\"description\">" },
  "duplicate-title": {
    where: "<head> → <title> (site-wide)",
    fix: "Give each page a unique <title>. Templates like <Page> | <Brand> are fine as long as <Page> varies. Common offenders: category pages sharing the category name, paginated archives, filter-parameter URLs that should be canonicalised.",
    why: "Duplicate titles tell Google these pages are interchangeable. Rankings for the target keyword get split across all duplicates, and only one typically surfaces in SERPs.",
    reference_url: "https://developers.google.com/search/docs/appearance/title-link",
  },
  "duplicate-description": {
    where: "<head> → <meta name=\"description\"> (site-wide)",
    fix: "Write a unique meta description per page. For large catalogues, generate descriptions from the page's own data (product attributes, article intro) rather than reusing a site-wide template.",
    why: "Duplicate descriptions are flagged in Search Console under 'HTML improvements'. Google often ignores them and auto-generates snippets instead — inconsistent branding across SERP results.",
  },

  // ─── Headings ────────────────────────────────────────────────────────────
  "missing-h1": {
    where: "<body> → <h1>",
    expected: "Exactly one <h1> summarising the page topic",
    fix: "Add a single <h1> near the top of the main content that states the page's specific topic. This is usually the same as or very close to the <title>. Style it however you want with CSS — semantic tag matters, not visual size.",
    why: "The <h1> is a strong relevance signal for the primary query. Missing H1s are a common cause of weak topical ranking.",
    reference_url: "https://developers.google.com/search/docs/appearance/structured-data/article",
  },
  "multiple-h1": {
    where: "<body> → multiple <h1> tags",
    expected: "Exactly one <h1> per page",
    fix: "Keep one <h1> per page — the primary topic. Demote additional <h1>s to <h2> or <h3> depending on heading hierarchy. HTML5 sectioning (article, section) technically allows multiple H1s but Google recommends one.",
    why: "Multiple H1s dilute the page's primary topic signal and make the document outline harder to parse for both crawlers and assistive technology.",
  },
  "h1-ok": { where: "<body> → <h1>" },

  // ─── Canonical / Duplicate Content ───────────────────────────────────────
  "missing-canonical": {
    where: "<head> → <link rel=\"canonical\">",
    expected: "<link rel=\"canonical\" href=\"https://.../this-page\"> pointing to the preferred URL",
    fix: "Add <link rel=\"canonical\" href=\"<absolute-URL>\"> inside <head>. For self-referential pages, point it at the current URL. For variant URLs (tracking params, pagination), point it at the clean canonical version.",
    why: "Canonicals tell Google which URL is the 'real' one when multiple URLs return similar content. Without canonicals, ranking signals scatter across duplicate URLs.",
    reference_url: "https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls",
  },
  "canonical-present": { where: "<head> → <link rel=\"canonical\">" },

  // ─── Meta Robots / Refresh ───────────────────────────────────────────────
  "meta-noindex": {
    where: "<head> → <meta name=\"robots\" content=\"noindex\">",
    fix: "Remove `noindex` from the meta robots tag — unless this page genuinely should not be indexed (staging, admin, duplicate, thin utility pages). Check whether the tag was shipped from staging accidentally.",
    why: "Any noindex directive removes the page from Google's index entirely. Accidental noindex on production pages is one of the fastest ways to tank organic traffic.",
    reference_url: "https://developers.google.com/search/docs/crawling-indexing/block-indexing",
  },
  "meta-refresh": {
    where: "<head> → <meta http-equiv=\"refresh\">",
    fix: "Remove the <meta http-equiv=\"refresh\"> tag. If you need to redirect, use a server-side 301 (permanent) or 302 (temporary) HTTP redirect instead.",
    why: "Meta-refresh redirects are slow, bad for accessibility (trap users), and don't pass ranking signal as cleanly as HTTP redirects. Google considers them a deprecated pattern.",
  },

  // ─── Social Integration ──────────────────────────────────────────────────
  "open-graph": {
    where: "<head> → <meta property=\"og:title|og:description|og:image\">",
    expected: "og:title, og:description, and og:image all present",
    fix: "Add the three core Open Graph tags inside <head>:\n<meta property=\"og:title\" content=\"...\">\n<meta property=\"og:description\" content=\"...\">\n<meta property=\"og:image\" content=\"https://.../hero.jpg\">\nUse an image ≥1200×630 for crisp previews.",
    why: "Open Graph tags control how links look when shared on Facebook, LinkedIn, Slack, WhatsApp, iMessage. Missing OG = ugly plain-link previews and materially lower click-through on social.",
    reference_url: "https://ogp.me/",
  },
  "twitter-card": {
    where: "<head> → <meta name=\"twitter:card\">",
    fix: "Add <meta name=\"twitter:card\" content=\"summary_large_image\"> plus twitter:title, twitter:description, and twitter:image inside <head>. Twitter falls back to OG tags but explicit Twitter tags give you control.",
    why: "Twitter/X card tags control how links render in tweets. Without them, links may show as plain text with no image preview.",
    reference_url: "https://developer.twitter.com/en/docs/twitter-for-websites/cards/overview/abouts-cards",
  },

  // ─── Images ──────────────────────────────────────────────────────────────
  "img-alt": {
    where: "<img> elements in body",
    expected: "Every <img> has a non-empty `alt` attribute (or alt=\"\" for decorative images)",
    fix: "Add meaningful `alt` text to every content <img>. For decorative images, use alt=\"\" (explicitly empty) so screen readers skip them. Describe what the image shows, not 'image of...'.",
    why: "Alt text is how Google Images understands visual content and is essential for accessibility (screen readers). Missing alt is also an accessibility audit failure (WCAG 1.1.1).",
    reference_url: "https://developers.google.com/search/docs/appearance/google-images",
  },
  "no-images": { where: "<body>" },

  // ─── Structured Data ─────────────────────────────────────────────────────
  "json-ld": {
    where: "<head> or <body> → <script type=\"application/ld+json\">",
    fix: "Add JSON-LD structured data matching the page type: Organization/WebSite on the homepage; Article/BlogPosting on articles; Product on product pages; BreadcrumbList on navigation. Validate with Google's Rich Results Test.",
    why: "Structured data unlocks rich results (star ratings, breadcrumbs, FAQ, site links) in SERPs. Rich results have higher CTR than plain blue links.",
    reference_url: "https://developers.google.com/search/docs/appearance/structured-data/intro-structured-data",
  },

  // ─── URL Structure ───────────────────────────────────────────────────────
  "lowercase-url": {
    where: "URL path",
    expected: "all lowercase",
    fix: "Standardise URLs to lowercase. Configure your server/CDN to 301-redirect mixed-case paths to their lowercase equivalents. Update internal links to use lowercase.",
    why: "URLs are case-sensitive on most servers, so /About and /about can be treated as duplicate pages — splitting signals and looking unprofessional.",
  },
  "hyphens-not-underscores": {
    where: "URL path",
    expected: "words separated by hyphens, not underscores",
    fix: "Use hyphens between words in URL slugs (/product-details not /product_details). 301-redirect existing underscore URLs to hyphen versions; update internal links.",
    why: "Google treats hyphens as word separators but historically treated underscores as joiners (product_details = one word). Hyphens are the accepted best practice.",
    reference_url: "https://developers.google.com/search/docs/crawling-indexing/url-structure",
  },

  // ─── Technical ───────────────────────────────────────────────────────────
  "render-blocking": {
    where: "<head> → <script src> without async/defer, and <link rel=\"stylesheet\">",
    fix: "Add `defer` (or `async` for independent scripts) to non-critical <script> tags. Inline critical CSS and load the rest with <link rel=\"preload\" as=\"style\" onload=...>. Target a first-paint time under 1.5s on 4G.",
    why: "Render-blocking resources delay the first paint, hurting Core Web Vitals (LCP). LCP is a confirmed Google ranking signal since 2021.",
    reference_url: "https://web.dev/articles/render-blocking-resources",
  },
  "html-nested-tables": {
    where: "<body> → nested <table><table>",
    fix: "Replace table-based layout with semantic HTML and CSS Grid / Flexbox. Reserve <table> for actual tabular data.",
    why: "Nested tables for layout are a 2000s pattern — they produce bloated HTML, poor responsive behaviour, and accessibility issues. Modern crawlers still parse them but it's a quality signal.",
  },
  "js-dependency": {
    where: "Initial HTML body (pre-JavaScript)",
    fix: "Server-side render (SSR) or pre-render key pages so critical content is in the initial HTML. Next.js, Nuxt, Astro, and Remix do this out of the box. At minimum, pre-render the homepage, category pages, and top product pages.",
    why: "Googlebot does render JavaScript but with a multi-day delay in some cases, and smaller search engines (Bing, DuckDuckGo) render poorly. Content-less initial HTML = slow or missed indexation.",
    reference_url: "https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics",
  },
  "template-content": {
    where: "<body> text",
    fix: "Search the page for placeholder text (Lorem ipsum, TODO, [Insert...], 'sample text') and replace with real copy before publishing. Add a pre-publish checklist step to catch these.",
    why: "Placeholder copy signals an unfinished page. Google can index it and users see it — both damaging. Search Console's 'Thin content' flag triggers on pages like these.",
  },
  "nofollow-external": {
    where: "<a href> pointing to external domains",
    fix: "Add rel=\"noopener\" to all external <a target=\"_blank\"> links (security). Add rel=\"nofollow\" to untrusted or user-generated outbound links, rel=\"sponsored\" to paid links, rel=\"ugc\" to user-generated content.",
    why: "Noopener prevents tabnabbing attacks. Nofollow/sponsored/ugc tell Google how much trust to pass — paid links without rel=\"sponsored\" are a Webmaster Guidelines violation.",
    reference_url: "https://developers.google.com/search/docs/essentials/spam-policies#link-spam",
  },

  // ─── Navigation ──────────────────────────────────────────────────────────
  breadcrumbs: {
    where: "Near top of <main> or in header",
    fix: "Add semantic breadcrumb markup: a <nav aria-label=\"Breadcrumb\"> containing an <ol> of links. Pair with BreadcrumbList JSON-LD so Google shows breadcrumbs in SERPs instead of the raw URL.",
    why: "Breadcrumbs improve UX (users understand where they are) and enable rich-result breadcrumbs in Google SERPs, which tend to increase CTR.",
    reference_url: "https://developers.google.com/search/docs/appearance/structured-data/breadcrumb",
  },
  "anchor-text": {
    where: "<a> link text",
    fix: "Replace generic link text ('click here', 'read more', 'learn more') with descriptive text that names the destination: 'Read the spring collection lookbook', 'See pricing plans'. Works better for both SEO and accessibility.",
    why: "Anchor text is one of Google's strongest ranking signals for the linked page. Generic anchors waste that signal and are a WCAG 2.4.4 failure.",
  },

  // ─── PageSpeed / CWV ─────────────────────────────────────────────────────
  "pagespeed-performance": {
    where: "Full page (runtime metrics)",
    expected: "PSI performance score ≥ 90",
    fix: "Run PageSpeed Insights on the homepage. Fix the highest-impact opportunities: image compression (WebP/AVIF), defer unused JavaScript, preconnect to critical origins, serve text compressed (gzip/brotli), and eliminate render-blocking resources.",
    why: "Core Web Vitals (LCP, INP, CLS) are confirmed ranking signals. Mobile PSI scores below 50 correlate with measurably worse SERP positions for competitive queries.",
    reference_url: "https://pagespeed.web.dev/",
  },
  "pagespeed-lcp": {
    where: "Largest Contentful Paint element (hero image or H1)",
    expected: "≤ 2.5s on mobile",
    fix: "Identify the LCP element in PSI. Usual culprits: hero image not optimised, lazy-loaded above-the-fold, LCP element loaded from JS. Preload the LCP image, serve WebP/AVIF at 2x, remove render-blocking CSS.",
    why: "LCP is the most impactful Core Web Vital. Pages failing LCP (>2.5s on mobile) see concrete SERP position loss.",
    reference_url: "https://web.dev/articles/optimize-lcp",
  },
  "pagespeed-cls": {
    where: "Layout shifts (full page)",
    expected: "≤ 0.1",
    fix: "Reserve space for images/videos with explicit width/height or aspect-ratio. Avoid injecting content above existing content (cookie banners, lazy ads). Load web fonts with font-display: swap + preload.",
    why: "CLS above 0.1 makes the page feel janky and users mis-click. Hard-failed CLS is a Core Web Vital failure and a ranking drag.",
    reference_url: "https://web.dev/articles/optimize-cls",
  },
  "pagespeed-inp": {
    where: "Interaction responsiveness (full page)",
    expected: "≤ 200ms",
    fix: "Break up long JavaScript tasks (>50ms) using requestIdleCallback or scheduler.yield. Debounce heavy handlers. Move expensive work off the main thread with web workers.",
    why: "INP replaced FID in March 2024 as the interaction Core Web Vital. Poor INP = users tapping and feeling nothing happened.",
    reference_url: "https://web.dev/articles/inp",
  },

  // ─── Validation / Broken / Directory ─────────────────────────────────────
  "w3c-valid": {
    where: "HTML source",
    fix: "Run the page through the W3C Nu HTML validator and fix errors in order: unclosed tags, duplicate IDs, unescaped ampersands, invalid attributes. Focus on errors — warnings are advisory.",
    why: "Invalid HTML can cause Googlebot's parser to stop early, silently dropping structured data and content beneath the broken element.",
    reference_url: "https://validator.w3.org/nu/",
  },
  "broken-links": {
    where: "Internal <a href> links",
    fix: "Identify the broken targets listed below. Either restore the destination page or 301-redirect to a relevant replacement. Update the source link text/href where possible.",
    why: "Broken internal links waste crawl budget, hurt UX, and leak PageRank into dead ends. They also signal low content maintenance quality to Google.",
  },
  "directory-structure": {
    where: "URL paths site-wide",
    fix: "Flatten deep URLs (>3 levels) where possible. Group related content into clear top-level sections: /blog/, /products/, /docs/. Use breadcrumbs to reinforce the hierarchy.",
    why: "Shallow hierarchies concentrate authority and are easier for crawlers and users to navigate. Pages buried 5+ clicks from the homepage are crawled less frequently.",
  },
  "footer-links": {
    where: "<footer>",
    fix: "Ensure the footer has links to: About, Contact, Privacy Policy, Terms. For e-commerce, add Shipping, Returns. For content sites, add Editorial/Corrections policies — these reinforce E-E-A-T signals.",
    why: "Footer policy links are an E-E-A-T (Experience, Expertise, Authoritativeness, Trust) signal. YMYL pages without them are penalised under Google's Quality Rater Guidelines.",
    reference_url: "https://developers.google.com/search/blog/2022/12/google-raters-guidelines-e-e-a-t",
  },
  spelling: {
    where: "<body> text",
    fix: "Run the page through a professional proofreading tool (Grammarly, ProWritingAid) and a human editor. Fix typos and commonly-misspelled technical/brand terms.",
    why: "Spelling is a content-quality signal in Google's Quality Rater Guidelines and directly damages user trust.",
  },

  // ─── Manual fallback ─────────────────────────────────────────────────────
  "browser-compat": {
    where: "Site-wide rendering across browsers/devices",
    fix: "Manually test the top 5 pages on: Chrome (desktop + Android), Safari (desktop + iOS), Firefox, and Edge. Focus on layout, font rendering, form behaviour, and interactive elements. Use BrowserStack or real devices.",
    why: "Browser-specific rendering bugs can silently hurt mobile UX, which correlates with ranking. Requires actual browsers — no programmatic equivalent.",
  },

  // ─── Go-Live Checklist (automated HTML head checks) ──────────────────────
  favicon: {
    where: "<head> of the homepage — <link rel=\"icon\"> or <link rel=\"shortcut icon\">",
    expected: "A valid <link rel=\"icon\"> pointing to an .ico/.png/.svg file",
    fix: "Add `<link rel=\"icon\" href=\"/favicon.ico\">` (and ideally a 32x32 PNG + SVG + Apple touch icon) to the site's base <head> template. Use the florist's logo as the source.",
    why: "The favicon is the tab icon + browser bookmark + SERP favicon. Missing favicons make the brand look unfinished and hurt CTR in Google's mobile results where the favicon is shown next to every listing.",
    reference_url: "https://developers.google.com/search/docs/appearance/favicon-in-search",
  },
  "viewport-meta": {
    where: "<head> of every page — <meta name=\"viewport\">",
    expected: "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"> on every page",
    fix: "Add `<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">` to the site's base <head> template.",
    why: "Without a viewport meta, mobile browsers render at desktop width and scale down — text becomes unreadable and tap targets become tiny. Google's mobile-friendly test fails, and Core Web Vitals (CLS, LCP on mobile) suffer.",
    reference_url: "https://developer.mozilla.org/en-US/docs/Web/HTML/Viewport_meta_tag",
  },
  "html-lang": {
    where: "<html> opening tag",
    expected: "<html lang=\"en\"> (or the correct ISO 639 language code)",
    fix: "Update the site template to output `<html lang=\"en\">` (or the site's actual content language).",
    why: "`lang` tells screen readers which language to speak in, tells Google which language the page is in (vs. auto-detecting), and is required by WCAG 2.1 (3.1.1).",
    reference_url: "https://www.w3.org/International/questions/qa-html-language-declarations",
  },
  "charset-meta": {
    where: "<head>, ideally as the very first child — <meta charset=\"utf-8\">",
    expected: "<meta charset=\"utf-8\"> within the first 1024 bytes of <head>",
    fix: "Add `<meta charset=\"utf-8\">` as the first tag inside <head>.",
    why: "Without a declared charset, browsers fall back to a best-guess encoding that varies by locale. Special characters (em-dashes, currency symbols, accented names) can render as mojibake.",
  },
  "footer-default-description": {
    where: "<footer> on the homepage",
    expected: "Custom florist-specific footer copy",
    fix: "Replace the default CMS/template footer text (e.g. \"Default footer description\", \"Powered by …\", \"Your footer here\") with the florist's actual business description, hours, and address.",
    why: "Default footer boilerplate tells visitors the site isn't finished, hurts conversion, and duplicates content across every page — a mild duplicate-content signal.",
  },
  "http-redirect": {
    where: "http://{domain} — the plain-HTTP entry point",
    expected: "301 (preferred) or 308 redirect to https://{domain}",
    fix: "Configure the web server / reverse proxy / CDN to answer any request on port 80 with a 301 Moved Permanently that sends the client to the same path over HTTPS. On Azure App Service, enable 'HTTPS Only' under TLS settings. On Cloudflare, turn on 'Always Use HTTPS'. For Nginx: `return 301 https://$host$request_uri;` in the :80 server block.",
    why: "If http:// serves content or only 302-redirects, Google may crawl the insecure version, browsers show a 'Not Secure' warning, and bookmarks/referrers land on the wrong protocol. A permanent 301 consolidates all link equity to the https version.",
    reference_url: "https://developers.google.com/search/docs/crawling-indexing/site-move-with-url-changes",
  },
  "www-both-reachable": {
    where: "Both https://{domain} and https://www.{domain}",
    expected: "Both hostnames respond with 2xx or 3xx",
    fix: "Configure DNS + web server so both the apex (example.com) and www (www.example.com) resolve and respond. One should 301-redirect to the other (the canonical), but neither should return a connection error or 4xx/5xx. If using Azure: add both custom domains to the App Service. If using Cloudflare: proxy both A/CNAME records. Don't forget the SSL cert must cover both.",
    why: "Users and backlinks arrive on both forms organically. If one is broken, you silently lose traffic — search engines drop the dead form from the index but referrals and typed URLs still hit 404s or DNS errors.",
    reference_url: "https://developers.google.com/search/docs/crawling-indexing/canonicalization",
  },
  "cdn-images": {
    where: "<img src> URLs on the homepage",
    expected: "Most images served from a CDN hostname (Cloudinary, CloudFront, Imgix, Fastly, Azure CDN, Shopify CDN, etc.)",
    fix: "Route image uploads through Cloudinary (the Hana default) or another CDN. In HanaPos, verify that the image upload pipeline rewrites URLs to `res.cloudinary.com/...`. For hard-coded template images, update the template to reference the CDN URL.",
    why: "CDN-served images get global edge caching, automatic format conversion (WebP/AVIF), and responsive resizing — that's worth 1–3 seconds on LCP in emerging markets. Images served from the origin also compete with HTML traffic for connection slots.",
    reference_url: "https://web.dev/articles/image-cdns",
  },

  // ─── DNS / Email-deliverability ──────────────────────────────────────────
  "dns-a-record": {
    where: "A record(s) at the domain's apex (no www)",
    expected: "≥1 public IPv4 address resolving the apex hostname",
    fix: "At your DNS provider (Cloudflare, Route 53, GoDaddy, Azure DNS, etc.) add an A record at the apex pointing to the origin server's public IP, or an ALIAS/ANAME record pointing to the CDN hostname if using a CDN that supports apex flattening.",
    why: "Without an A record on the apex, typing the domain directly (without www) returns NXDOMAIN and the site is unreachable for that form. Google also crawls the apex form — it must resolve.",
    reference_url: "https://developers.cloudflare.com/dns/manage-dns-records/how-to/create-dns-records/",
  },
  "dns-cname": {
    where: "www.{domain}",
    expected: "CNAME (typical for CDN setups) or A record for www",
    fix: "Add a CNAME at your DNS provider pointing www → the apex, the CDN hostname, or the app service hostname. Many CDNs require a CNAME on www rather than an A record. If your platform (Azure App Service, Vercel) requires it, add an A record instead.",
    why: "Users type `www.yoursite.com` out of habit. If www doesn't resolve, that traffic dies — and Google may treat the absent www as a signal the site isn't production-ready.",
    reference_url: "https://developers.google.com/search/docs/crawling-indexing/canonicalization",
  },
  "dns-mx-records": {
    where: "MX records at the domain's apex",
    expected: "≥1 MX record pointing to the florist's mail provider (Google Workspace, Microsoft 365, Zoho, Fastmail, etc.)",
    fix: "Before moving the domain to Hana-managed DNS, **capture the existing MX records from the old DNS zone** and recreate them exactly in the new zone. Also copy SPF, DKIM, and any other email-related TXT records. Missing this step silently breaks order confirmations, password resets, and florist contact mail.",
    why: "Per the Hana pre-launch checklist: losing MX records during domain cutover is one of the most common launch incidents. No MX = no email works. Florists lose orders without realising the cause.",
    reference_url: "https://support.google.com/a/answer/33915",
  },
  "dns-spf": {
    where: "TXT record at the domain's apex",
    expected: 'TXT record starting with "v=spf1" authorizing sending servers',
    fix: 'Add a TXT record at the apex that declares authorized senders. Example for Google Workspace: `v=spf1 include:_spf.google.com ~all`. For Microsoft 365: `v=spf1 include:spf.protection.outlook.com -all`. Include every service that sends on the domain (Mailgun, SendGrid, etc.).',
    why: "Without SPF, mail providers (especially Gmail and Outlook) flag outgoing mail as spam or outright reject it. Since Feb 2024, Gmail requires SPF for bulk senders — order confirmation mail gets quarantined.",
    reference_url: "https://dmarc.org/overview/",
  },
  "dns-dmarc": {
    where: "TXT record at _dmarc.{apex}",
    expected: 'TXT record starting with "v=DMARC1" — start with p=none for monitoring',
    fix: 'Add a TXT record at `_dmarc.yoursite.com` with: `v=DMARC1; p=none; rua=mailto:dmarc-reports@yoursite.com`. Start with `p=none` to gather reports without impact, then tighten to `p=quarantine` and `p=reject` over weeks once you verify only legitimate senders are signing.',
    why: "DMARC ties SPF + DKIM together and tells receivers how to handle fakes. Google & Yahoo's Feb 2024 bulk-sender policy requires DMARC — without it, promotional mail and order confirmations get quarantined or bounced.",
    reference_url: "https://dmarc.org/overview/",
  },

  // ─── Phase D — Go-Live Checklist (per-website config driven) ─────────────
  "old-url-redirects": {
    where: "website.redirect_map (per-website list of old → new paths)",
    expected: "Every entry returns a 301 or 308 to a working destination",
    fix: "Collect the previous website's URLs from server logs, Google Search Console (Legacy → Coverage → Excluded), or the old sitemap. Add a permanent 301 redirect for each one at the web server / CDN / Next.js config level. Target the closest equivalent page on the new site — never redirect blindly to the homepage (Google treats that as a soft-404).",
    why: "When a site migrates, every old URL in Google's index, in backlinks, and in bookmarks needs a permanent forward pointer. Without redirects, link equity and organic traffic vanish within weeks of the cutover.",
    reference_url: "https://developers.google.com/search/docs/crawling-indexing/site-move-with-url-changes",
  },
  "category-product-count": {
    where: "Category / collection pages identified by `category_url_pattern`",
    expected: "Every category page links to at least `min_products_per_category` (default 12) products",
    fix: "Populate thin categories with more products, or merge them into a larger parent category. Empty categories should be unpublished or return a friendly 'coming soon' page that doesn't rank. The 12-product floor is the Hana pre-launch standard — below that, the category looks barren to visitors and Google's thin-content heuristics flag it.",
    why: "Categories with 1–2 products convert poorly (users bounce to competitors) and are often flagged by Google as thin content. The 12-product floor is the Hana pre-launch standard from the website creation checklist.",
  },

  // ─── Phase E1 — heuristic crawl checks (replace manual items) ────────────
  "store-hours-displayed": {
    where: "Footer + /contact page",
    expected:
      "A recognizable hours pattern (e.g. \"Mon–Fri 9am–5pm\") in the footer or on the contact page",
    fix: "Add the florist's actual store hours to the homepage footer (most templates have a slot for this) and the Contact page. Use a clear `<time>` block or plain text matching the locale's standard hours format.",
    why: "Customers checking 'are you open' and Google's local SERP rich results both look for displayed hours. Missing hours costs walk-in/phone leads and weakens Google Business Profile signal alignment.",
  },
  "nav-consistency": {
    where: "Site-wide top navigation + footer navigation",
    expected:
      "The same primary navigation appears on every page (link counts within ±1 of the homepage)",
    fix: "Investigate template rendering bugs: check whether menu items are conditional on user/auth/route state, whether one page type uses a different layout, or whether a CMS plugin is silently dropping entries on certain pages.",
    why: "Inconsistent navigation creates orphan pages (no links in = no rank), confuses users mid-flow, and breaks crawl-budget efficiency.",
  },
  "payment-loaded": {
    where: "Checkout / cart page (heuristic URL discovery)",
    expected:
      "A recognised payment processor SDK script tag is present (Stripe, Square, PayPal, Braintree, Authorize.Net)",
    fix: "Verify the payment provider SDK is loading on the checkout flow. In HanaPos, ensure the web-processing toggle is on and live API keys are populated. Check browser DevTools → Network for the provider's JS file.",
    why: "If the SDK isn't loaded, the checkout form may render but card-token submission silently fails — the florist accepts an order with no money flowing.",
  },
  "image-quality": {
    where: "<img src> URLs on the homepage",
    expected:
      "All images load, are larger than 200×200 px, and their HTML width/height attributes match the file's natural aspect ratio",
    fix: "Replace tiny/placeholder images with full-resolution assets. For stretched images, either remove the conflicting width/height HTML attributes, OR re-export the source asset at the correct aspect ratio. Use a CDN with on-the-fly resize (Cloudinary) so each viewport gets a properly sized variant.",
    why: "Stretched and tiny images make a site look unfinished and hurt CLS / LCP. Real-device QA usually catches these but a programmatic check is faster and more thorough.",
  },
  "domain-registrar": {
    where: "WHOIS record at the domain's registry",
    expected:
      "Registrar OR Registrant Organization contains the expected name (default: 'hana'; override via EXPECTED_REGISTRAR env var)",
    fix: "Transfer the domain into the Hana registrar account per the contract (full transfer for % SEO sites, management only for flat-rate sites). Once the transfer completes, WHOIS will show the new registrar and registrant — re-run the audit to flip this rule to pass.",
    why: "Without the transfer, future DNS edits, renewals, and SSL operations require chasing the customer for credentials — every minute lost is a minute the site might be down.",
    reference_url:
      "https://www.icann.org/resources/pages/transfers-2014-09-29-en",
  },
  "domain-expiry": {
    where: "WHOIS record at the domain's registry",
    expected: "Expiry date ≥30 days away (warn at ≤30, fail at ≤7 or expired)",
    fix: "Renew the domain at the registrar — usually a one-click action. Set auto-renew so this never falls below 30 days. If the registrar isn't Hana-managed, ask the customer to renew before the cutover plan starts.",
    why: "An expired domain takes the entire site offline and may be parked or claimed by a squatter within hours. The cost of avoiding this is ~$15/yr.",
  },
  "web-processing-live": {
    where: "Checkout / cart page — payment-processor SDK + client keys",
    expected:
      "Recognised LIVE / production keys (e.g. pk_live_…, sq0idp-…, production_…). Test or sandbox keys (pk_test_…, sandbox-…) FAIL the check.",
    fix: "In HanaPos admin → Website → Payment settings, switch from test/sandbox to LIVE credentials and re-enter the live publishable + secret keys from the processor dashboard (Stripe, Square, etc.). Redeploy or hot-reload the site so the new keys ship to the browser.",
    why: "A site that ships test/sandbox keys to production accepts orders that never settle real money — the florist sees an order, the customer's card is never charged, and reconciliation breaks. The cost of catching this in QA is zero; the cost of catching it post-launch is every order placed in the meantime.",
    reference_url:
      "https://docs.stripe.com/keys",
  },

  // ─── Go-Live Checklist (manual / human sign-off only) ────────────────────
  "test-order-placed": {
    where: "Live checkout flow",
    fix: "Place one real credit-card order end-to-end on the live site, confirm the charge hits the processor, then cancel immediately.",
    why: "The only way to verify the payment processor, order pipeline, confirmation email, and florist notification actually work together. Cannot be simulated.",
  },
  "seo-team-approval": {
    where: "Pre-launch review",
    fix: "SEO team signs off on titles, descriptions, schema, canonicals, sitemaps, and redirect map before the site flips to production.",
    why: "Catches issues that slip past automated checks — branding, keyword intent, tone, intent matching between copy and meta tags.",
  },
  "domain-credentials-saved": {
    where: "Hana domain-credentials sheet",
    fix: "Record registrar, login, DNS provider, and recovery contact in the shared credentials sheet before go-live.",
    why: "Without credentials on file, future DNS changes or renewals become emergencies. Required for ongoing support handover.",
    reference_url: "https://docs.google.com/spreadsheets/d/1xNkYWPSRI132989Yj9BuFk3llhX5bSkmQswfE_XV7Ac/edit",
  },
  // domain-transferred, image-review-done, menu-rendering-qa,
  // store-hours-displayed → automated as `domain-registrar`,
  // `image-quality`, `nav-consistency`, `store-hours-displayed`
  // (the last keeps the same id but is now site-level rather than manual).
  "azure-service-group-general": {
    where: "Azure Portal — App Service → Configuration",
    fix: "Move the site's App Service from the 'staging' resource group/plan into the 'general' (production) group before go-live.",
    why: "Staging plans have limited compute and are shared; production group has autoscale and monitoring hooks configured.",
  },
  // web-processing-enabled → automated as `web-processing-live` via
  // payment-key fingerprint scan on the checkout page.
  "delivery-areas-configured": {
    where: "HanaPos admin → Delivery settings",
    fix: "Cross-check configured delivery cities, zip codes, and funeral homes against the list provided by the florist's intake team. Missing zips block orders silently.",
    why: "A missing zip code rejects the checkout with 'we don't deliver here' — florist loses the sale without knowing why.",
  },
};

/**
 * Return the static guide for a rule, or an empty object if unknown.
 * Safe to call with any rule id.
 */
export function guideForRule(rule: string): RuleGuide {
  return RULE_GUIDE[rule] ?? {};
}
