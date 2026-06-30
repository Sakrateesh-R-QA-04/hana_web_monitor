# Hana Web Monitoring System

An **internal** tool that tracks **uptime**, **performance**, and **errors** across your
team's websites, sends **email alerts** on state changes, and shows everything on a clean
dashboard with **response-time charts**. Public signup is disabled — accounts are provisioned
by an admin in Supabase.

Stack: **Next.js 14 (App Router) · TypeScript · Tailwind · Supabase (Postgres + Auth) ·
Resend · Recharts · node-cron**.

---

## Features

- 🔐 Supabase email/password auth — admin-provisioned only, protected `/dashboard` routes
- 🌐 Add a **website** (name + base URL); monitor **every page** of it independently
- 🗺️ **Sitemap sync** — pulls all URLs from `/sitemap.xml` (follows sitemap indexes) and turns each into a monitored route
- ⏱️ Scheduled checks (Vercel Cron or local `node-cron`), per-site intervals 1/5/10/15/30/60 min
- 📊 Per-route and per-site uptime %, avg response time, last check, recent logs
- 🚨 Email alerts on DOWN / RECOVERED — scoped to the specific route, with a
  per-site **consecutive-failure threshold** to suppress flapping
- 🧹 Nightly log retention — automatic cleanup of old check logs and alerts
- 🩺 Dead-man indicator on the dashboard if the monitor cron stops running
- 🔍 **SEO audit per site** — on-demand scan that grades 25+ automated checks
  from the product SEO checklist (meta tags, headings, canonical, Open Graph,
  image alt, robots.txt, sitemap.xml, HTTPS, duplicate content) plus manual
  checklist items (page speed, browser compat, anchor-text quality, etc.)
  - Runs as a **background job** — fire the audit, navigate anywhere; queue
    more audits on other sites while the first one is still running.
  - **Realtime notifications** — a bell in the sidebar surfaces completions
    with a toast, even if you're on a different page.
  - **Past 3 audits** per site, switchable from the report header.
  - **PDF download** of any audit (via `/api/websites/[id]/seo/[auditId]/pdf`).
  - **Extra programmatic checks** — render-blocking assets, nested-table
    layout, JS-only rendering, placeholder/template copy, external-link
    `rel` hygiene, breadcrumb presence, and generic anchor text are all
    detected from the fetched HTML.
  - **Advanced checks via public APIs** — Google PageSpeed Insights
    (desktop + mobile performance scores), W3C HTML validator, internal
    broken-link scan, footer structure, directory-structure analysis,
    and URL spelling. No paid APIs. Only **cross-browser/device testing**
    remains as a manual checklist item.
- 🧾 Logs table with site name + route path, filter by status or keyword
- 🌓 Dark mode, responsive layout
- 🛡️ Row-Level Security — users only see their own data

---

## Project structure

```
.
├── app/
│   ├── layout.tsx                 # Root layout + ThemeProvider
│   ├── page.tsx                   # Redirects → /dashboard (no landing page)
│   ├── globals.css
│   ├── login/page.tsx             # Auth — login (signup removed)
│   ├── auth/
│   │   ├── callback/route.ts      # Supabase OAuth / magic-link callback
│   │   └── signout/route.ts       # POST → sign out
│   ├── dashboard/
│   │   ├── layout.tsx             # Sidebar + auth guard
│   │   ├── page.tsx               # Overview (stats, websites table, alerts)
│   │   ├── websites/
│   │   │   ├── page.tsx           # Websites list + AddWebsiteForm
│   │   │   └── [id]/page.tsx      # Website detail (chart, logs, alerts)
│   │   ├── logs/page.tsx          # Global logs with filters
│   │   └── alerts/page.tsx        # Global alerts history
│   └── api/
│       ├── websites/route.ts              # GET list, POST create
│       ├── websites/[id]/route.ts         # GET/PATCH/DELETE website
│       ├── websites/[id]/sync/route.ts    # POST — fetch sitemap, insert routes
│       ├── websites/[id]/routes/route.ts  # GET/POST routes for a website
│       ├── routes/[id]/route.ts           # PATCH/DELETE a single route
│       └── cron/monitor/route.ts          # Scheduled monitoring sweep
├── components/                    # UI components (Sidebar, Charts, Forms, etc.)
├── hooks/useWebsites.ts           # Client-side fetch hook
├── lib/
│   ├── supabase/{client,server,middleware}.ts
│   ├── email.ts                   # Resend wrapper + email templates
│   └── utils.ts                   # cn, formatters, URL normalizer
├── services/
│   ├── monitor.ts                 # pingUrl, checkAndRecord, runMonitoringSweep
│   ├── websites.ts                # Website CRUD + aggregated stats
│   ├── routes.ts                  # Route CRUD, route stats, sitemap sync
│   └── sitemap.ts                 # Fetch + parse sitemap.xml (recurses indexes)
├── scripts/cron.ts                # Local cron (node-cron) — POSTs to /api/cron/monitor
├── supabase/schema.sql            # Tables, RLS policies, view
├── types/database.ts              # Typed Supabase schema
├── middleware.ts                  # Session refresh + route guard
├── vercel.json                    # Vercel Cron definition
├── tailwind.config.ts · postcss.config.js · next.config.js · tsconfig.json
├── .env.example
└── README.md
```

---

## Getting started

### 1. Install dependencies

```bash
npm install
```

### 2. Create a Supabase project

1. Create a project at [supabase.com](https://supabase.com).
2. In **SQL Editor**, paste and run [`supabase/schema.sql`](supabase/schema.sql).
3. In **Authentication → Providers → Email**, enable email sign-in.
4. In **Authentication → Settings**, turn **OFF** "Enable new user signups" — accounts are
   admin-provisioned only.

### Adding users (admin)

1. Supabase dashboard → **Authentication → Users → Add user → Create new user**.
2. Enter the teammate's email and a temporary password; tick **Auto Confirm User**.
3. Share the credentials through a secure channel. They can change their password later
   via Supabase's password-reset flow.

### 3. Configure Resend (for email alerts)

1. Sign up at [resend.com](https://resend.com) and create an API key.
2. Verify a sending domain or use Resend's `onboarding@resend.dev` for testing.

### 4. Set environment variables

Copy `.env.example` → `.env.local` and fill in:

```bash
NEXT_PUBLIC_SUPABASE_URL=https://<your-project>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=...
SUPABASE_SERVICE_ROLE_KEY=...           # server-only; used by /api/cron/monitor
CRON_SECRET=<long-random-string>        # header auth for the cron endpoint
RESEND_API_KEY=re_...
ALERT_FROM_EMAIL=alerts@yourdomain.com
NEXT_PUBLIC_APP_URL=http://localhost:3000
```

### 5. Run

```bash
npm run dev          # Next.js at http://localhost:3000
npm run cron         # (in a 2nd terminal) pings /api/cron/monitor every minute
```

Sign up, add a few websites, and watch logs appear within a minute.

---

## Scheduling the monitor

The endpoint `POST /api/cron/monitor` runs one sweep: every active website whose last
check is older than its `interval_minutes` gets pinged, logged, and (on state changes)
triggers an alert.

**Auth:** the request must include `x-cron-secret: $CRON_SECRET` (or
`Authorization: Bearer $CRON_SECRET`).

Pick one scheduler:

### Option A — Vercel Cron (recommended for Vercel deploys)

`vercel.json` declares two schedules:

```json
{
  "crons": [
    { "path": "/api/cron/monitor",  "schedule": "* * * * *" },
    { "path": "/api/cron/cleanup",  "schedule": "0 3 * * *" }
  ]
}
```

Vercel automatically attaches the `Authorization: Bearer $CRON_SECRET` header
when `CRON_SECRET` is set as a project env var. `monitor` runs every minute;
`cleanup` runs nightly at 03:00 UTC.

### Option B — Local `node-cron` (development / self-hosted)

```bash
npm run cron
```

Runs [`scripts/cron.ts`](scripts/cron.ts) which hits both endpoints:
`/api/cron/monitor` every minute and `/api/cron/cleanup` daily at 03:00 local.

### Option C — External cron (cron-job.org, GitHub Actions, etc.)

Call `POST https://<your-app>/api/cron/monitor` on a 1-minute schedule with the secret
header.

---

## Database schema (summary)

| Table | Purpose |
|---|---|
| `websites` | One row per monitored site — name, base URL, interval, **alert_threshold**, alert email, sitemap URL. |
| `routes` | One row per path on a site (`/`, `/pricing`, `/api/health`, …). Logs link here. |
| `monitoring_logs` | One row per route check — status, HTTP code, response_ms, error. |
| `alerts` | State-change incidents (DOWN / RECOVERED) scoped to a route. |
| `cron_heartbeats` | Single-row-per-job liveness marker — updated on every sweep. |
| `route_uptime_stats` (view) | Per-route 24h uptime %, avg response, check count. |
| `website_uptime_stats` (view) | Site-level roll-up (avg across routes + routes-down count). |

All tables have **RLS** enabled — users only see rows for websites they own.
Inserts into `monitoring_logs` and `alerts` happen from the server via the **service-role
key** (bypasses RLS, so the cron worker can write).

See [`supabase/schema.sql`](supabase/schema.sql) for the full definition.

---

## How monitoring works

[`services/monitor.ts`](services/monitor.ts):

1. `runMonitoringSweep` loads active websites, then all active routes under them. It
   filters routes whose `last_checked_at` is older than the parent site's
   `interval_minutes`, and runs checks with bounded concurrency (10).
2. `pingUrl` performs `GET (base_url + route.path)` with a 15s timeout. Status < 400 = UP;
   non-2xx/3xx, timeout, DNS failure, or network error = DOWN.
3. `checkAndRecord` writes a `monitoring_logs` row for the route, updates
   `routes.last_status` / `last_checked_at`, and on **state change** inserts an `alerts`
   row and emails the site's `alert_email` (DOWN or RECOVERED) via
   [`lib/email.ts`](lib/email.ts).

Failures are logged, not thrown — one bad route never aborts the sweep.

### Failure threshold (alert debouncing)

Each website has an `alert_threshold` (default **2**). A DOWN alert only
fires once the most recent `threshold` checks for a route are **all** DOWN —
so a single 5xx blip from a transient network hiccup never pages anyone.
Recovery alerts fire on the first UP check (no debouncing on the way back).

- `alert_threshold = 1` → alert on the first failed check (old behaviour).
- `alert_threshold = 2` → wait for 2 consecutive failures (default).
- Higher values are useful for noisy routes.

The route's `last_status` reflects the *confirmed* state, not the raw last
check, so the dashboard badge doesn't flip DOWN on a single blip either.

### Cron heartbeat ("dead-man" banner)

Every sweep upserts `cron_heartbeats.last_seen_at` for `name = 'monitor'`.
The dashboard layout includes a [`<MonitorHeartbeat />`](components/MonitorHeartbeat.tsx)
server component that reads this value and renders a banner when it's stale
(> 3 minutes) or missing — so a silently-failed cron doesn't go unnoticed.

### SEO audits ([`services/seo.ts`](services/seo.ts))

Each site has an on-demand SEO audit at
`/dashboard/websites/[id]/seo`. Clicking **Run SEO audit** kicks off
[`POST /api/websites/[id]/seo`](app/api/websites/[id]/seo/route.ts), which
runs in the background and writes results to `seo_audits` + `seo_issues`.

The audit runs two layers of checks:

1. **Site-level** — `robots.txt` reachability & disallow rules, sitemap
   availability, sitemap referenced in robots.txt, HTTPS, custom 404 page,
   www-vs-apex consistency.
2. **Per-route** (up to 50 pages) — fetches HTML and grades:
   - Title (presence, length, duplicates across pages)
   - Meta description (presence, length, duplicates)
   - Exactly one `<h1>` per page
   - Canonical tag
   - Meta robots (flags `noindex`) + meta refresh (hard fail)
   - Open Graph (`og:title`, `og:description`, `og:image`)
   - Twitter card
   - Image `alt` coverage
   - Structured data (JSON-LD)
   - URL hygiene (lowercase, hyphens vs underscores)
   - Render-blocking `<script>`/`<link rel=stylesheet>` counts in `<head>`
   - Nested `<table>` layout detection
   - JS-only rendering detection (body text length after stripping scripts)
   - Placeholder copy (`Lorem ipsum`, `TODO`, `Your text here`, etc.)
   - External link `rel` hygiene (`nofollow` / `noopener`)
   - Breadcrumb markup presence on non-home routes
   - Generic anchor text (`click here`, `read more`, etc.)

3. **Advanced (site-level, via `services/seoAdvanced.ts`)**:
   - **Directory structure** — heuristic analysis of route-path grouping
   - **URL/title spelling** — match against a list of common misspellings
   - **Footer audit** — presence of `<footer>`, link count, common items
     (Privacy, Terms, Contact, Sitemap)
   - **W3C HTML validation** — POSTs homepage HTML to
     `validator.w3.org/nu?out=json` (free public API)
   - **Broken-link scan** — HEAD requests on the first ~25 internal links
     from the homepage
   - **PageSpeed Insights (mobile + desktop)** — Google's free public
     Lighthouse API (`PAGESPEED_API_KEY` optional for higher rate limit)

Only **cross-browser/device testing** remains as a `manual` item, because
that genuinely requires real browsers (Playwright etc.).

Scoring: `pass` = 1, `warn` = 0.5, `fail` = 0 (info/manual excluded). A score
above 80 is healthy.

Checklist source:
<https://docs.google.com/spreadsheets/d/1ix-7YZgr14Kb1EFPXRglJ5O92PZPe_mem3yigxJZIRM>

### Log retention ([`app/api/cron/cleanup/route.ts`](app/api/cron/cleanup/route.ts))

A second cron job runs nightly to trim history:

- `monitoring_logs` older than `LOG_RETENTION_DAYS` (default **30**) — deleted.
- `alerts` older than `ALERT_RETENTION_DAYS` (default **90**) — deleted.

Both values are env vars; override in `.env.local` if you need longer history.
The endpoint returns a summary so it's easy to confirm from the Vercel logs:

```json
{
  "ok": true,
  "logs":   { "retention_days": 30, "deleted": 1042891, "cutoff": "…" },
  "alerts": { "retention_days": 90, "deleted":      12, "cutoff": "…" }
}
```

### Sitemap sync ([`services/sitemap.ts`](services/sitemap.ts))

When you add a site (or click **Sync sitemap** on the detail page):

1. Fetch `{sitemap_url ?? base_url + /sitemap.xml}` with a 15s timeout.
2. If the response is a `<sitemapindex>`, recurse into each nested `<sitemap>` (max depth 3).
3. Otherwise, extract every `<loc>` URL, keep only those on the same host as the base URL,
   and normalize them to paths (`/pricing`, `/blog/post-1`, …).
4. Upsert into the `routes` table — existing paths are left alone, new paths are inserted
   with `is_active = true`. Max 500 routes per site (extras are truncated).

---

## UI pages

| Route | Description |
|---|---|
| `/` | Redirects to `/dashboard` (then to `/login` if not signed in) |
| `/login` | Sign in — no public signup |
| `/dashboard` | Overview — stat cards, all sites, recent alerts |
| `/dashboard/websites` | Manage websites (add, pause, delete) — sitemap sync runs on add |
| `/dashboard/websites/[id]` | Site detail — per-route status table, sync button, add route, logs, alerts |
| `/dashboard/logs` | Global logs table with site name + route path, filters |
| `/dashboard/alerts` | Global alerts history, linking to the affected site |

---

## Security notes

- `SUPABASE_SERVICE_ROLE_KEY` is **server-only** — never imported from client code.
- RLS policies restrict all reads/writes to `auth.uid() = user_id`.
- The cron endpoint requires a shared secret header; rotate if leaked.
- Outgoing HTTP checks use a fixed User-Agent and don't follow non-http(s) schemes.

---

## Roadmap (bonus features scaffolded)

- ✅ Pause/resume monitoring (`is_active` toggle)
- ✅ Multiple check intervals (1/5/10/15/30/60 min)
- ✅ Status badges
- ✅ Dark mode
- Further ideas: SSL expiry checks, Slack/Discord webhooks, status pages, regional probes.

---

## License

MIT
