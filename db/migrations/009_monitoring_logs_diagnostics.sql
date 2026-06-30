/*
 * Adds diagnostic columns to dbo.hwm_monitoring_logs so every log row carries
 * unambiguous evidence of WHICH layer was slow or broken when a route
 * was reported DOWN.
 *
 * Before this migration, a DOWN row exposed only:
 *   status, status_code, response_ms, error_message, checked_at
 *
 * Which left an ambiguity flagged after migration 008 (and confirmed in
 * the field): when monitor.mssql.ts::checkAndRecord wrote a row, was the
 * target site genuinely slow/down, or was the DB write itself queued
 * behind another transaction's shared locks? The user couldn't tell.
 *
 * Two new columns close the gap:
 *
 *   probe_started_at — set client-side (Node clock) the instant before
 *                      fetch() begins. Combined with `checked_at` (set
 *                      by the DB DEFAULT at INSERT commit time), the
 *                      derived value
 *                          DATEDIFF(ms,
 *                              DATEADD(ms, response_ms, probe_started_at),
 *                              checked_at)
 *                      is the DB-side write latency — purely the queue +
 *                      INSERT cost, with no chicken-and-egg required.
 *
 *   error_source     — classification of the failure mode:
 *                          target  — HTTP 4xx/5xx from the website
 *                          dns     — ENOTFOUND / EAI_AGAIN
 *                          tls     — certificate / TLS handshake error
 *                          network — ECONNREFUSED / ECONNRESET / fetch failed
 *                          timeout — AbortError after the request budget
 *                          client  — anything else thrown locally (bug)
 *                          (NULL for UP rows)
 *
 * Existing 7.6M rows get NULL on both columns — they predate the
 * instrumentation and that's fine; the diagnostic script filters them
 * out by `probe_started_at IS NOT NULL`. The ALTER itself is a
 * metadata-only change on MSSQL (nullable column, no default), so it
 * completes in milliseconds regardless of table size.
 *
 * No index. Current diagnostics filter on `checked_at >= DATEADD(MINUTE,
 * -15, …)` first, then aggregate — those reads already hit the
 * (checked_at) index and the new columns ride along on the row. We'll
 * revisit if we add dashboard widgets that filter by error_source.
 *
 * Apply once:
 *   npm run db:apply -- db/migrations/009_monitoring_logs_diagnostics.sql
 */

SET NOCOUNT ON;
GO

ALTER TABLE dbo.hwm_monitoring_logs
    ADD probe_started_at DATETIME2(3) NULL,
        error_source     VARCHAR(16)  NULL;
GO

PRINT 'monitoring_logs diagnostics columns added (probe_started_at, error_source).';
GO
