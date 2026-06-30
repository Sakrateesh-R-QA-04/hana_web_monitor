# Deployment & operations runbook

This document covers running the Hana Web Monitor against the
**non-Supabase** stack: Microsoft SQL Server (data), NextAuth.js
(auth), and the local filesystem (storage). The application also still
supports the original Supabase-only deployment — every backend is
selected by an environment variable.

---

## 1. Backend selection — the three flags

| Flag                      | Values                  | Default     | Picks                                           |
| ------------------------- | ----------------------- | ----------- | ----------------------------------------------- |
| `USE_MSSQL`               | `1` / unset             | unset       | `1` → Kysely + MSSQL data; unset → Supabase     |
| `AUTH_BACKEND`            | `nextauth` / `supabase` | `supabase`  | Auth provider                                   |
| `STORAGE_BACKEND`         | `filesystem` / `supabase` | `supabase` | Where compat screenshots + downtime PDFs live |
| `NEXT_PUBLIC_AUTH_BACKEND`| `nextauth` / `supabase` | `supabase`  | Client-side mirror of `AUTH_BACKEND` (used by `LoginForm`) |

The flags are **independent** — flipping one doesn't require flipping
the others. Common combinations:

| Use case                        | `USE_MSSQL` | `AUTH_BACKEND` | `STORAGE_BACKEND` |
| ------------------------------- | ----------- | -------------- | ----------------- |
| Original Supabase-only          | unset       | `supabase`     | `supabase`        |
| Self-hosted MSSQL + filesystem  | `1`         | `nextauth`     | `filesystem`      |
| MSSQL data, Supabase auth       | `1`         | `supabase`     | `supabase`        |
| Migration evaluation (rollback) | unset       | `supabase`     | `supabase`        |

---

## 2. Environment variables

### Always required

```
NEXTAUTH_SECRET=<32+ char random string>
NEXTAUTH_URL=https://your-domain
NEXT_PUBLIC_APP_URL=https://your-domain
```

`NEXTAUTH_SECRET` is also used as the HMAC signing key for filesystem
storage URLs when `STORAGE_BACKEND=filesystem`. Rotating it
invalidates outstanding signed URLs (1h TTL for compat screenshots,
7d for downtime PDFs).

### Required when `USE_MSSQL=1`

```
USE_MSSQL=1
MSSQL_SERVER=<host or fqdn>
MSSQL_PORT=1433                   # optional — defaults to 1433
MSSQL_INSTANCE=SQLEXPRESS         # optional — only for named instances
MSSQL_DATABASE=<db name>
MSSQL_USER=<sql login>
MSSQL_PASSWORD=<password>
MSSQL_TRUST_CERT=1                # optional — sets trustServerCertificate
```

> Named instances require **SQL Server Browser** running on the host
> for TCP port discovery. Otherwise pin `MSSQL_PORT` to the listener.

### Required when `STORAGE_BACKEND=filesystem`

```
STORAGE_BACKEND=filesystem
STORAGE_ROOT=/var/lib/hana-web-monitor/storage   # absolute path recommended
```

Allowed buckets are whitelisted in `lib/storage/filesystem.ts`:
`compat-screenshots` and `downtime-reports`. Any other bucket name is
rejected.

### Required when `AUTH_BACKEND=nextauth`

```
AUTH_BACKEND=nextauth
NEXT_PUBLIC_AUTH_BACKEND=nextauth
```

Plus, the application needs at least one user in the `dbo.users`
table. Create one with:

```
npm run users:create -- --email=admin@example.com --password='<strong>'
```

### Still needed when keeping Supabase

```
NEXT_PUBLIC_SUPABASE_URL=https://...supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon>
SUPABASE_SERVICE_ROLE_KEY=<service-role>
```

The service-role key is also still required by `STORAGE_BACKEND=supabase`
(used inside `lib/storage/supabase.ts`).

---

## 3. First-time MSSQL setup

1. **Provision the database** — any MSSQL 2019+ instance. SQL Server
   2025 RTM has been verified.
2. **Create a SQL login** with `db_datareader`, `db_datawriter`, and
   permission to execute the included stored procs / read views.
3. **Run the schema migrations** (in order):
   - `db/migrations/001_users.sql` — `dbo.users` for NextAuth
   - `db/migrations/002_indexes_phase4.sql` — supporting indexes
   - `db/migrations/003_retention_cleanup.sql` — retention proc

   The applier handles `GO` batch separators automatically:
   ```
   npm run db:apply -- db/migrations/001_users.sql
   npm run db:apply -- db/migrations/002_indexes_phase4.sql
   npm run db:apply -- db/migrations/003_retention_cleanup.sql
   ```
4. **Create your first user** — `npm run users:create -- ...` (above).
5. **Smoke-test the connection**:
   ```
   npm run db:smoke
   npm run monitor:smoke
   ```
   Both must pass before flipping the production traffic.

### Migrating existing data from Postgres

If you're moving from Supabase to MSSQL with existing data:

```
npm run migrate:mssql:dry       # prints the plan, makes no writes
npm run migrate:mssql           # actually runs
```

The migrator chunks `monitoring_logs` (the largest table — 1.97M
rows in our environment) by keyset pagination, and chunks any large
UPDATE during data backfill into 100K-row batches to avoid statement
timeouts. Estimate ~30 min per million log rows on a single VPS.

---

## 4. Filesystem storage operational notes

The serving route is `/api/storage/[bucket]/[...path]?exp=...&sig=...`.
Signed URLs are HMAC-SHA256 against `NEXTAUTH_SECRET` plus the bucket,
path, and expiry. They are tamper-evident — flip one byte and the
serving route returns 403.

### Backup

A plain rsync is sufficient:

```
rsync -avz --delete /var/lib/hana-web-monitor/storage/ \
  backup-host:/srv/backups/hana-storage/
```

Include the database dump in the same backup window so the references
match. Compat screenshots are ~50KB each and downtime PDFs are
~30-200KB; budget ~1GB/month based on our usage.

### Restore

Restore the storage tree to its original `STORAGE_ROOT`. The
filenames are deterministic (timestamp- or build-derived), so signed
URLs minted before the restore continue to work for their TTL.

### Pruning old artefacts

Compat screenshots and downtime PDFs accumulate forever by default.
A simple find-based cleanup is safe:

```
# Delete compat screenshots older than 90 days
find /var/lib/hana-web-monitor/storage/compat-screenshots \
  -type f -mtime +90 -delete

# Delete downtime PDFs older than 30 days
find /var/lib/hana-web-monitor/storage/downtime-reports \
  -type f -mtime +30 -delete
```

The dashboard handles missing screenshot files gracefully (renders a
placeholder) — no schema cleanup needed.

---

## 5. Cron / daemon

`lib/cronDaemon.ts` boots from `instrumentation.ts` when the Next.js
server starts. It runs:

| Task                          | Cadence | Implementation                                    |
| ----------------------------- | ------- | ------------------------------------------------- |
| Uptime monitor sweep          | 60s     | `services/monitor` (backend-aware)                |
| Compat build worker           | 30s     | `services/compatRunner`                           |
| Slack long-down notifier      | 60s     | `services/longDownNotifier` (no `sb` param)       |
| Sitemap auto-sync             | 15min   | `services/sitemapSync`                            |

To run the cron in a separate process (production hosts that can't
keep an HTTP server warm):

```
DISABLE_INTERNAL_CRON=1 npm run start    # web server, no cron
npm run cron                             # cron-only worker
```

When `USE_MSSQL=1` and Supabase env vars are absent, the daemon boots
without constructing a Supabase client and logs:
`[daemon] running without Supabase client (USE_MSSQL=1)`. The MSSQL
service impls receive a null `sb` argument and ignore it.

---

## 5b. Retention scheduling (MSSQL only)

The MSSQL build does **not** auto-prune old logs/alerts — there is no
`pg_cron` equivalent inside SQL Server, so retention is delegated to
your scheduler of choice. Migration `003_retention_cleanup.sql`
installs the stored procedure `dbo.run_monitoring_cleanup`, which
matches the Postgres-side retention rules:

| Scope                       | Retention |
| --------------------------- | --------- |
| `monitoring_logs` UP rows   | 24 hours  |
| `monitoring_logs` DOWN rows | 7 days    |
| `alerts` RECOVERED rows     | 24 hours  |
| `alerts` DOWN rows          | 90 days   |

The procedure deletes in 100K-row batches so the transaction log
stays small and other writers don't block on lock escalation.

### Manual run

```
npm run db:cleanup
```

Output is one line per scope plus a total — easy to parse from logs:

```
[cleanup] alerts.DOWN          deleted=       0
[cleanup] alerts.RECOVERED     deleted=    8368
[cleanup] monitoring_logs.DOWN deleted=   68134
[cleanup] monitoring_logs.UP   deleted= 1823925
[cleanup] total deleted: 1900427 in 142068ms
```

### Scheduling options

**Recommended cadence:** every hour. The first run prunes the entire
backlog; subsequent runs touch only the last hour's worth of expired
rows and finish in seconds.

**SQL Agent job (Standard/Enterprise editions):**
```sql
USE msdb;
EXEC sp_add_job @job_name = 'hana_monitoring_cleanup';
EXEC sp_add_jobstep
    @job_name = 'hana_monitoring_cleanup',
    @step_name = 'run cleanup',
    @subsystem = 'TSQL',
    @database_name = 'hana_web_monitor',
    @command = 'EXEC dbo.run_monitoring_cleanup';
EXEC sp_add_schedule
    @schedule_name = 'hourly',
    @freq_type = 4,                  -- daily
    @freq_interval = 1,
    @freq_subday_type = 8,           -- hourly
    @freq_subday_interval = 1;
EXEC sp_attach_schedule
    @job_name = 'hana_monitoring_cleanup',
    @schedule_name = 'hourly';
EXEC sp_add_jobserver @job_name = 'hana_monitoring_cleanup';
```

**Windows Task Scheduler (SQL Express — no SQL Agent):**

The repo ships a one-shot installer that registers both the app
service AND the cleanup job in one go — see §5c below. For the manual
equivalent:

```
schtasks /Create ^
  /TN "HanaMonitoringCleanup" ^
  /TR "cmd /c cd /d C:\path\to\Monitoring System && npm run db:cleanup" ^
  /SC HOURLY ^
  /RL HIGHEST
```

**systemd timer (Linux):**
```ini
# /etc/systemd/system/hana-cleanup.service
[Service]
Type=oneshot
WorkingDirectory=/opt/hana-web-monitor
ExecStart=/usr/bin/npm run db:cleanup
User=hana

# /etc/systemd/system/hana-cleanup.timer
[Timer]
OnCalendar=hourly
Persistent=true

[Install]
WantedBy=timers.target
```
Then `systemctl enable --now hana-cleanup.timer`.

> The scheduled task runs `npm run db:cleanup`, which delegates to
> `EXEC dbo.run_monitoring_cleanup`. The procedure is the source of
> truth for retention rules — if you ever change the cutoffs, edit
> migration 003 and re-apply (`CREATE OR ALTER` makes the migration
> idempotent).

---

## 5c. Running cron without VS Code (Windows + SQL Express)

If you've been keeping VS Code open just to host the cron loop, this
section gets you off that. Designed for the common Windows + SQL
Server Express setup:

| Concern | Solved by |
| --- | --- |
| App + in-process cron (monitor / compat / Slack / sitemap) | `HanaMonitor-App` scheduled task — runs `npm run start` at boot |
| SQL retention (no SQL Agent on Express) | `HanaMonitor-Cleanup` scheduled task — hourly `npm run db:cleanup` |

### One-time setup

1. **Build the app once:** `npm run build`
2. **From an *elevated* PowerShell** (right-click → Run as Administrator):
   ```
   cd "C:\Users\sakrateesh\Desktop\Monitoring System"
   powershell -ExecutionPolicy Bypass -File scripts\windows\Install-CronTask.ps1
   ```
   The script registers two tasks, runnable as your current Windows
   user, set to auto-restart on crash, with the app starting at boot.

3. **Start them now** (otherwise they fire on next reboot):
   ```
   Start-ScheduledTask -TaskName HanaMonitor-App
   Start-ScheduledTask -TaskName HanaMonitor-Cleanup
   ```

4. **Confirm they're running:**
   ```
   Get-ScheduledTask -TaskName HanaMonitor-* | Format-Table TaskName,State,NextRunTime
   ```
   And verify the app responds: `curl http://localhost:3000/api/cron/monitor -X POST -H "x-cron-secret: $env:CRON_SECRET"`.

### What the script does

- Locates `npm.cmd` (avoids PATH-resolution issues that hit Task
  Scheduler in some user contexts)
- Creates `HanaMonitor-App` with trigger `AtStartup`,
  `RunLevel=Highest`, restart-on-failure (10× with 1-min gap),
  no time limit, hidden window
- Creates `HanaMonitor-Cleanup` with a `Once + RepetitionInterval=1h`
  trigger so it fires every hour from registration onwards

### Modes

```
# Default: production-built server (run `npm run build` first)
powershell -ExecutionPolicy Bypass -File scripts\windows\Install-CronTask.ps1

# Or: dev server with Turbopack hot-reload (slower, useful for staging)
powershell -ExecutionPolicy Bypass -File scripts\windows\Install-CronTask.ps1 -Mode dev
```

### Uninstall

```
powershell -ExecutionPolicy Bypass -File scripts\windows\Uninstall-CronTask.ps1
```

### Why not SQL Server Agent?

SQL Server Express does not ship with SQL Server Agent — the job
scheduler that Standard / Enterprise editions use. Even on those
editions, only the **retention cleanup** belongs in MSSQL; the rest
of the cron loop (HTTP probes, Playwright runs, Slack POSTs, PDF
generation) needs a Node process. So Windows Task Scheduler ends up
being the right answer regardless of edition for everything except
the SQL retention proc.

If you upgrade to a non-Express edition, the retention task moves
inside SQL Agent — see the earlier subsection. The
`HanaMonitor-Cleanup` task can then be removed.

### Diagnose a stuck task

```
# Most recent run + last result code
Get-ScheduledTaskInfo -TaskName HanaMonitor-App | Select-Object LastRunTime, LastTaskResult, NumberOfMissedRuns

# Tail the live HTTP cron log via the dashboard:
#   /dashboard → top banner shows monitor heartbeat staleness
```

`LastTaskResult` of `0` = success; non-zero = exit code from the
underlying `npm` process (look up via `net helpmsg <code>` or the
HRESULT lookup tables).

---

## 6. Monitoring & health checks

| Endpoint / signal                                    | Means                                       |
| ---------------------------------------------------- | ------------------------------------------- |
| `dbo.cron_heartbeats.last_seen_at` (name='monitor')  | Last successful sweep — alert at >3 min old |
| `npm run db:smoke`                                   | DB reachability + view + stored proc        |
| `npm run monitor:smoke`                              | End-to-end sweep through Kysely             |
| Dashboard top banner                                 | Live dead-man indicator                     |

Slow-query logging is built in: any Kysely query above the threshold
in `db/index.ts` logs `[db] slow query (Nms): SQL...`. Tune the
threshold per environment.

---

## 7. Rollback plan

Each phase can be rolled back independently by flipping its flag:

| Phase    | Roll back by                                              |
| -------- | --------------------------------------------------------- |
| Storage  | `STORAGE_BACKEND=supabase` — buckets and paths unchanged  |
| Auth     | `AUTH_BACKEND=supabase` + `NEXT_PUBLIC_AUTH_BACKEND=supabase` |
| Data     | unset `USE_MSSQL` — Supabase Postgres remains source of truth until you stop writing to it |

If `USE_MSSQL=1` has been live and you need to roll back, **stop new
writes first** (set the app to read-only) and reverse-sync any deltas
back to Postgres before flipping the flag. There is no built-in
two-way replication.

---

## 8. Deployment checklist

Before promoting a new deployment to production:

- [ ] `npx tsc --noEmit -p tsconfig.json` exits 0
- [ ] `npm run db:smoke` passes
- [ ] `npm run monitor:smoke` passes
- [ ] `dbo.users` has at least one row when `AUTH_BACKEND=nextauth`
- [ ] `STORAGE_ROOT` exists and is writable by the Node user
- [ ] `NEXTAUTH_SECRET` is set (and 32+ chars)
- [ ] Reverse proxy passes `/api/storage/*` through unchanged (no path rewrites)
- [ ] Supporting indexes from `002_indexes_phase4.sql` are present (`npm run db:verify-indexes`)
- [ ] `dbo.run_monitoring_cleanup` is installed (`003_retention_cleanup.sql` applied)
- [ ] Hourly retention scheduler configured (SQL Agent / Task Scheduler / systemd-timer)
- [ ] One full cron tick has run since boot (heartbeat fresh)

---

## 9. Known gaps / follow-ups

- `app/auth/callback/route.ts` is Supabase-only; harmless when
  `AUTH_BACKEND=nextauth` (no callback redirects target it).
- Realtime in `components/SeoNotifications.tsx` is gone — the
  component now polls `/api/seo/notifications` every 20s. UX
  difference is sub-second.
- The migrator (`scripts/migrate-to-mssql.ts`) is one-way and
  Supabase-source-only.
