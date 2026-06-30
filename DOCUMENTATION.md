# Hana Web Monitoring System

A friendly, plain-English guide to the internal monitoring tool we built for the
florist sites that Hana Software runs. If you're new to the codebase, start here.

---

## 1. What this app does (in one paragraph)

It watches our florist websites 24/7 and tells us when something breaks.
Specifically, it does four jobs:

1. **Uptime monitoring** — pings every page we care about every few minutes and
   records whether it answered or not.
2. **SEO audits** — crawls the site and checks ~40 rules (titles, meta tags,
   sitemaps, broken images, redirects, store hours, payment keys…).
3. **Cross-browser screenshots** — opens the site in Chromium, Firefox, and
   WebKit at desktop + mobile sizes so we can see if the layout breaks anywhere.
4. **Alerts** — emails us when a page goes down, and sends a Slack ping if it
   stays down for more than 30 minutes.

Everything lives in one Next.js app talking to one Supabase project. There is no
separate backend service.

---

## 2. The big picture

```
┌──────────────────────────────────────────────────────────────┐
│  Browser                                                     │
│  └─ /dashboard, /websites/[id], /seo, /compat, /alerts       │
└──────────────────┬───────────────────────────────────────────┘
                   │  React Server Components
┌──────────────────▼───────────────────────────────────────────┐
│  Next.js 16 (App Router) — one repo, both UI and APIs        │
│  ├─ app/dashboard/...     server components, render data     │
│  ├─ app/api/...           route handlers (Slack test, etc.)  │
│  ├─ services/             pure business logic                │
│  └─ lib/cronDaemon.ts     in-process scheduler (dev / VPS)   │
└──────────────────┬───────────────────────────────────────────┘
                   │  @supabase/ssr
┌──────────────────▼───────────────────────────────────────────┐
│  Supabase (Postgres + Auth + Storage)                        │
│  ├─ websites, routes, monitoring_logs, alerts                │
│  ├─ seo_audits, seo_issues                                   │
│  ├─ compat_builds                                            │
│  ├─ Views: route_uptime_stats, website_uptime_stats          │
│  └─ RPCs: logs_for_website, hourly_uptime_for_website, ...   │
└──────────────────────────────────────────────────────────────┘
                   │
┌──────────────────▼───────────────────────────────────────────┐
│  External                                                    │
│  ├─ Resend (transactional email)                             │
│  ├─ Slack incoming webhook (long-down alerts)                │
│  ├─ Playwright (compat captures, uses local browsers)        │
│  └─ WHOIS / TLS sockets (domain + cert expiry)               │
└──────────────────────────────────────────────────────────────┘
```

There is no message queue, no Redis, no separate worker. The cron daemon runs
inside the Next.js process (or inside Supabase's pg_cron — see deployment
section).

---

## 3. The four feature areas

### 3.1 Uptime monitoring

**What it does**: every minute the daemon picks the routes whose
`interval_minutes` window has elapsed, hits each URL, and writes a row to
`monitoring_logs` (UP/DOWN, status code, response time).

**What you'll see**:

- **Dashboard** — one card per site with current status, uptime %, last
  response time. Sites with active incidents float to the top.
- **Website detail page** — the UptimeRobot-style "last 24 hours" hourly bar
  chart, the response-time line chart, currently-up duration ("Up for 5d 14h"),
  and a per-route table.
- **Alerts page** — every DOWN/RECOVERED event with PDF export.

**How alerts fire**: when a route hits `alert_threshold` consecutive DOWN
checks, we write an `alerts` row, send an email via Resend, and (after 30 min
still down) post to Slack.

### 3.2 SEO audits

**What it does**: crawls the sitemap (or follows links), grades each page
against 40+ rules, and writes findings to `seo_issues`.

**What's checked** (highlights):

- **Basics**: title length, meta description, H1, canonical, robots, charset,
  viewport, html lang, favicon
- **Performance hints**: image quality (tiny/oversized via `sharp`), CDN images
- **Florist-specific**: store-hours present, navigation consistent across
  pages, payment widget loaded with **live** keys (we mask the key for safety)
- **Domain hygiene**: WHOIS registrar matches expected, domain expiry > 30
  days, SSL certificate expiry > 30 days
- **URL hygiene**: redirect map verified (old URLs → new URLs return 301/308),
  category pages have ≥ N products, http→https redirects, www both reachable
- **Sitemaps**: sitemap.xml exists and parses

**Live vs staging**: each website can have a `staging_url`. When you run an
audit, you pick the environment. Staging audits downgrade severity for rules
that don't matter pre-launch (e.g. "live payment keys" becomes a pass).

**Output**: a score (0–100), a summary card per category, and a downloadable
PDF report.

### 3.3 Cross-browser compatibility

**What it does**: opens the site in three engines (Chromium, Firefox, WebKit)
× multiple viewports and saves a screenshot of each. While capturing it also
records:

- Console errors and pageerror events (up to 5 sample messages)
- Failing network requests (HTTP ≥ 400 or transport errors)
- Page load time (`loadEventEnd – navigationStart`)

**Where the work happens**: `services/compatRunner.ts` calls Playwright
locally. Browsers must be installed (`npx playwright install`). The
`postinstall` script in `package.json` does this automatically.

**The tricky bits we hit**:

- Long pages exceed Playwright's 32767px screenshot limit on mobile viewports.
  We try `fullPage: true` first, fall back to a 16000px clipped capture.
- `waitUntil: "networkidle"` never fires on sites with analytics heartbeats.
  We use `domcontentloaded` instead.
- Browser launch can hang behind a Windows firewall prompt. We wrap launches
  in a 65s timeout.

**Output**: a `compat_builds` row with embedded `screenshots[]` JSON, plus a
PDF report with thumbnails (downscaled to 900px JPEG via `sharp`).

### 3.4 Alerts & Slack

- Every DOWN crossing the `alert_threshold` writes to `alerts` and emails the
  contact in `alert_email` (or the global env var).
- A separate "long-down notifier" (`services/longDownNotifier.ts`) finds DOWN
  alerts older than `SLACK_DOWN_THRESHOLD_MINUTES` (default 30) where
  `slack_notified_at IS NULL`, posts a Slack Block Kit message, and stamps the
  row so we don't double-send.
- Per-site `slack_webhook_url` overrides the global `SLACK_WEBHOOK_URL`.
- "Test ping" button on the edit modal hits `/api/websites/[id]/slack-test` to
  verify the webhook before saving.

---

## 4. Setup (first-time, local)

### Prerequisites

- Node 20+
- A Supabase project (free tier is fine)
- A Resend account if you want emails (optional)
- A Slack workspace if you want long-down pings (optional)

### Steps

```bash
# 1. Install deps. The postinstall hook also downloads the three Playwright
#    browser engines (~350 MB total). On first run Windows will prompt for
#    firewall access — allow it.
npm install

# 2. Copy the env template and fill it in
cp .env.example .env.local

# 3. Apply the migrations to Supabase
#    Easiest path: paste each file in supabase/migrations/*.sql into the
#    Supabase SQL Editor in numerical order.
#    Or use the Supabase CLI:
supabase link --project-ref <ref>
supabase db push

# 4. Run the dev server
npm run dev
```

Sign up via the login page (Supabase Auth), then add your first site on the
**Websites** screen.

### Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | yes | Project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | yes | Client-side reads |
| `SUPABASE_SERVICE_ROLE_KEY` | yes | Cron + admin writes (server-only!) |
| `RESEND_API_KEY` | optional | Outbound email |
| `ALERT_FROM_EMAIL` | optional | "From" address for alerts |
| `SLACK_WEBHOOK_URL` | optional | Global fallback for long-down pings |
| `SLACK_DOWN_THRESHOLD_MINUTES` | optional | Default 30 |
| `LOG_RETENTION_DAYS` | optional | Default 30 — daily 03:00 cleanup window |
| `EXPECTED_REGISTRAR` | optional | Used by the `domain-registrar` SEO rule |
| `DISABLE_INTERNAL_CRON` | optional | Set to `1` on platforms where you trigger crons externally (Vercel) |

---

## 5. How the cron daemon works

`lib/cronDaemon.ts` runs four ticks inside the Next.js process:

| Tick | Frequency | Job |
| --- | --- | --- |
| `monitorTick` | 60 s | Pings due routes, writes `monitoring_logs`, fires alerts |
| `compatTick` | 30 s | Picks up queued `compat_builds` rows and runs Playwright |
| `slackTick` | 60 s | Long-down notifier (DOWN > 30 min, not yet pinged) |
| `cleanupTick` | every 5 min, acts at 03:00 local | Trims `monitoring_logs` and `compat_builds` older than retention |

It boots automatically on first request via `instrumentation.ts`. Each tick
holds an in-flight guard so a slow run never overlaps itself. Set
`DISABLE_INTERNAL_CRON=1` to suppress it (use this on Vercel and trigger via
`/api/cron/...` endpoints + Vercel Cron instead).

You can also run it standalone:

```bash
npm run cron
```

---

## 6. The data model

The `types/database.ts` file is the source of truth for all shapes. Quick tour:

| Table | Purpose |
| --- | --- |
| `websites` | One row per site. Holds base_url, staging_url, interval, alert_threshold, redirect_map, slack_webhook_url, etc. |
| `routes` | One row per URL we monitor under a website. |
| `monitoring_logs` | The raw ping log. Indexed by `(route_id, checked_at desc)` and by `checked_at desc`. |
| `alerts` | DOWN / RECOVERED events. `slack_notified_at` is set after the long-down ping. |
| `seo_audits` | One audit run. References `target_environment` (live/staging) and `target_url`. |
| `seo_issues` | One finding per audit, with structured `metadata` (current_value, expected_value, fix, why…). |
| `compat_builds` | One Playwright run with embedded `screenshots[]` JSON and per-shot telemetry. |
| `cron_heartbeats` | One row per cron task, last-seen timestamp. |

**Views**:

- `route_uptime_stats` — per-route 24h uptime + raw `up_checks_24h` count.
- `website_uptime_stats` — per-site rollup, weighted by check count (so a site
  with 10 routes × 1000 checks doesn't get its uptime dragged down by a single
  flaky 50-check route).

**RPCs** (Postgres functions called from JS):

- `logs_for_website(p_website_id, p_limit)` — recent logs across all routes.
- `alerts_for_website(p_website_id, p_limit)` — recent alerts.
- `hourly_uptime_for_website(p_website_id)` — pre-aggregated 24 hourly buckets
  for the bar chart. Replaces fetching 144k log rows to JS.

---

## 7. Migrations summary

Apply in order. Each is a single SQL file in `supabase/migrations/`.

| # | What it adds |
| --- | --- |
| 001 | `alert_threshold` column + cron heartbeats table |
| 002 | SEO tables and basic RLS |
| 003 | `logs_for_website`, `alerts_for_website` RPCs |
| 004 | Realtime publication for SEO tables |
| 005 | `seo_issues.metadata` jsonb column |
| 006 | Staging URL column + per-environment audit columns |
| 007 | Go-live config (redirect_map, category/product patterns, min products) |
| 008 | `compat_builds` table |
| 009 | Shared access — drops per-user RLS, every authenticated user sees every row |
| 010 | First attempt at fixing `website_uptime_stats` (superseded by 012) |
| 011 | `slack_webhook_url` on websites + `slack_notified_at` on alerts |
| 012 | Performance fix — restored two-step weighted aggregation for uptime stats |
| 013 | `logs_checked_at_desc_idx`, `alerts_created_at_desc_idx` + 30-day window guards in RPCs |
| 014 | `hourly_uptime_for_website` RPC for the bar chart |

After applying SQL, always run `notify pgrst, 'reload schema';` so PostgREST
sees the new columns.

---

## 8. Per-website settings reference

These are the knobs on the **Edit website** modal:

| Setting | What it does |
| --- | --- |
| `name` | Friendly name shown in the dashboard |
| `base_url` | Production URL — what we monitor + audit |
| `staging_url` | Optional staging URL for SEO audits |
| `interval_minutes` | How often we ping each route (1 / 5 / 10 / 15 / 30 / 60) |
| `alert_threshold` | Consecutive DOWN checks needed before alerting (1 = immediate) |
| `is_active` | Pauses monitoring without deleting |
| `alert_email` | Per-site override of the global from-address |
| `sitemap_url` | Used by SEO audit if site doesn't expose `/sitemap.xml` |
| `redirect_map` | Old → new URL pairs. Empty disables the `old-url-redirects` rule |
| `category_url_pattern` | Regex identifying category pages (null → code default) |
| `product_url_pattern` | Regex identifying product link paths (null → code default) |
| `min_products_per_category` | Floor for the `category-product-count` rule (default 12) |
| `slack_webhook_url` | Per-site override of the global Slack webhook |

---

## 9. Common troubleshooting

**Audit failed with "Could not find the 'metadata' column…"**
Migration 005 wasn't applied or PostgREST hasn't reloaded its schema. Paste
the migration into the SQL editor and run `notify pgrst, 'reload schema';`.

**Hourly bar chart only shows 1–2 colored bars at 9 AM**
The page used to fetch the most recent 500 logs. On a high-route site that's
≈5 minutes of activity. The fix is migration 014's RPC. Make sure it's
applied.

**Dashboard shows uptime as "1.00%" when it's actually 100%**
Unit mismatch between `uptimeOverWindow` (now returns 0–100) and
`formatPercent` (expects 0–100). Should be fixed since migration 012; if you
see it again, check that `lib/uptime.ts::uptimeOverWindow` returns
`(ups / total) * 100` and the threshold checks compare against 99/95 (not
0.99/0.95).

**Postgres error 57014 (query_canceled) on dashboard**
A query is hitting the 8s statement timeout. Make sure migrations 012 and 013
are applied — they restore the weighted aggregation and add the
`logs_checked_at_desc_idx` index.

**Playwright: "Executable doesn't exist at firefox-15XX"**
Browser version mismatch. Run `npx playwright install chromium firefox webkit`.
The `postinstall` script does this automatically on `npm install`.

**Compat captures all show "failed" badge despite 3/3 captured**
Old bug. The badge now keys off `storage_path` (true source of truth), not the
error string. If you reintroduce this, check that `services/compatRunner.ts`
distinguishes "result undefined" from "result.error is null" — see the
`r === undefined ? "no result" : r.error` line.

**Edit modal field labels render right-aligned**
The modal opens from a `<td className="text-right">`, and `text-align`
inherits through the DOM regardless of `position: fixed`. Add `text-left` to
the modal's overlay wrapper.

**"Forbidden" error opening a website detail page**
Leftover JS-level `if (website.user_id !== userId) throw "Forbidden"` from
before the shared-access migration (009). Remove it from
`services/routes.ts::requireWebsite`.

---

## 10. Deployment notes

### On a small VPS (recommended, $5–10/mo)

This is the simplest path. The internal cron daemon runs in-process, Playwright
browsers stay installed, and in-memory caches (WHOIS, SSL) persist across
requests.

```bash
# On the box
git clone <repo>
cd hana-web-monitoring-system
npm install                      # installs Playwright browsers via postinstall
cp .env.example .env.local
npm run build
NODE_ENV=production npm start
```

Front it with nginx + a Let's Encrypt cert. Use `pm2` or `systemd` to keep
`npm start` alive.

### On Vercel

Works with constraints:

1. Set `DISABLE_INTERNAL_CRON=1`.
2. Build `/api/cron/monitor` and `/api/cron/notify-long-down` route handlers
   that call the same service functions, then schedule them in `vercel.json`:

   ```json
   {
     "crons": [
       { "path": "/api/cron/monitor", "schedule": "* * * * *" },
       { "path": "/api/cron/notify-long-down", "schedule": "* * * * *" }
     ]
   }
   ```
3. **Drop the Playwright compat feature** or move it to a separate box —
   browser binaries are ~350 MB, Vercel's serverless function limit is 250 MB.
4. Move WHOIS/SSL caches from in-memory to Postgres (they reset per request
   on serverless).

---

## 11. Where to find things in the codebase

```
app/
  dashboard/
    page.tsx                         # The main dashboard
    websites/[id]/page.tsx           # Website detail (uptime + SEO + compat tabs)
    alerts/page.tsx                  # Alerts table with PDF export
    seo/[auditId]/page.tsx           # SEO audit detail
    compat/[buildId]/page.tsx        # Compat build detail
  api/
    websites/[id]/slack-test/route.ts
    cron/...                         # (if you build Vercel-style triggers)
components/
  Sidebar.tsx, DashboardShell.tsx    # Collapsible nav
  StatCard.tsx, UptimeBars.tsx       # Dashboard widgets
  EditWebsiteModal.tsx               # Per-site settings
  SeoCompatPanel.tsx                 # Combined audit + compat actions
services/
  routes.ts, websites.ts             # CRUD wrappers
  monitor.ts                         # The uptime ping logic
  seo.ts, seoRedirects.ts            # SEO audit engine + rules
  compatRunner.ts                    # Playwright capture worker
  slack.ts, longDownNotifier.ts      # Slack integration
  whoisCheck.ts, sslCheck.ts         # Domain & cert expiry
  imageQuality.ts                    # sharp-based image checks
  seoPdf.ts, compatPdf.ts            # PDF report renderers
lib/
  cronDaemon.ts                      # The in-process scheduler
  uptime.ts                          # Bucketing + duration helpers
  supabase/server.ts, client.ts      # Supabase client factories
types/
  database.ts                        # Source of truth for all DB shapes
supabase/migrations/                 # 001 → 014, apply in order
scripts/
  cron.ts                            # Standalone cron runner
  status.ts                          # Quick health check CLI
instrumentation.ts                   # Boots cronDaemon on first request
```

---

## 12. Glossary

- **Route** — a single URL we monitor (e.g. `/`, `/products`, `/checkout`).
- **Website** — a group of routes sharing a `base_url` and config.
- **Audit** — one SEO scan run. Creates one `seo_audits` row + N `seo_issues`.
- **Build** — one Playwright cross-browser capture run.
- **Long-down** — a DOWN alert that has stayed unresolved past the 30-minute
  threshold.
- **Heartbeat** — a row in `cron_heartbeats` that proves a tick ran recently.
  Useful for "is the daemon alive?" checks.

---

That's the whole tour. If you're stuck, the two files most worth reading first
are `types/database.ts` (data shapes) and `lib/cronDaemon.ts` (what actually
runs in the background). Everything else is leaves on those two trunks.
