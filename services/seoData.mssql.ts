/**
 * MSSQL impl of the SEO data-access helpers — see seoData.supabase.ts
 * for the docstring/contract.
 *
 * JSON columns (`summary`, `metadata`) are stored as nvarchar(max) in
 * MSSQL — stringify on insert, parse on read.
 */
import { sql } from "kysely";
import { db } from "@/db";
import { parseJson, stringifyJson } from "@/db/json";
import { pgError } from "@/lib/utils";
import type { SeoEnvironment, SeoIssue } from "@/types/database";

// Re-export the same types so the barrel doesn't have to think.
export type {
  SeoAuditRow,
  SeoIssueInsert,
} from "./seoData.supabase";
import type { SeoAuditRow, SeoIssueInsert } from "./seoData.supabase";

// ── Lifecycle ────────────────────────────────────────────────────────

export async function createSeoAudit(input: {
  websiteId: string;
  environment: SeoEnvironment;
  targetUrl: string;
}): Promise<SeoAuditRow> {
  try {
    const inserted = await db
      .insertInto("hwm_seo_audits")
      .values({
        website_id: input.websiteId,
        status: "running",
        target_environment: input.environment,
        target_url: input.targetUrl,
      })
      .output([
        "inserted.id",
        "inserted.website_id",
        "inserted.status",
        "inserted.pages_scanned",
        "inserted.score",
        "inserted.summary",
        "inserted.started_at",
        "inserted.finished_at",
        "inserted.error_message",
        "inserted.target_environment",
        "inserted.target_url",
      ])
      .executeTakeFirstOrThrow();
    // summary is nvarchar(max) — parse if non-null.
    return {
      ...inserted,
      summary: parseJson<Record<string, unknown>>(inserted.summary),
    } as SeoAuditRow;
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "createSeoAudit"
    );
  }
}

export async function insertSeoIssues(
  issues: SeoIssueInsert[]
): Promise<void> {
  if (issues.length === 0) return;

  // MSSQL caps a single statement at 2,100 parameters. Each row sends
  // 9 columns, so the safe upper bound is ~233 rows per INSERT. We
  // chunk at 200 to leave headroom (and to keep individual statements
  // small enough that lock contention stays minimal). A 5,000-issue
  // audit takes 25 round-trips instead of one — still fast.
  const CHUNK_SIZE = 200;
  const rows = issues.map((i) => ({
    audit_id: i.audit_id,
    website_id: i.website_id,
    route_id: i.route_id,
    category: i.category,
    rule: i.rule,
    severity: i.severity,
    title: i.title,
    detail: i.detail,
    metadata: stringifyJson(i.metadata) as unknown as string | null,
  }));

  try {
    for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
      const slice = rows.slice(i, i + CHUNK_SIZE);
      await db.insertInto("hwm_seo_issues").values(slice).execute();
    }
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "insertSeoIssues"
    );
  }
}

export async function markSeoAuditDone(
  auditId: string,
  fields: {
    pages_scanned: number;
    score: number | null;
    summary: Record<string, unknown> | null;
  }
): Promise<void> {
  try {
    await db
      .updateTable("hwm_seo_audits")
      .set({
        status: "done",
        finished_at: new Date(),
        pages_scanned: fields.pages_scanned,
        score: fields.score,
        summary: stringifyJson(fields.summary) as unknown as string | null,
      })
      .where("id", "=", auditId)
      .execute();
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "markSeoAuditDone"
    );
  }
}

export async function markSeoAuditFailed(
  auditId: string,
  errorMessage: string
): Promise<void> {
  try {
    await db
      .updateTable("hwm_seo_audits")
      .set({
        status: "failed",
        finished_at: new Date(),
        error_message: errorMessage,
      })
      .where("id", "=", auditId)
      .execute();
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "markSeoAuditFailed"
    );
  }
}

// ── Reads ────────────────────────────────────────────────────────────

export async function getLatestAudit(
  websiteId: string
): Promise<SeoAuditRow | null> {
  try {
    const row = await db
      .selectFrom("hwm_seo_audits")
      .selectAll()
      .where("website_id", "=", websiteId)
      .orderBy("started_at", "desc")
      .offset(0)
      .fetch(1)
      .executeTakeFirst();
    if (!row) return null;
    return {
      ...row,
      summary: parseJson<Record<string, unknown>>(row.summary),
    } as SeoAuditRow;
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "getLatestAudit"
    );
  }
}

export async function listRecentAudits(
  websiteId: string,
  limit = 3
): Promise<SeoAuditRow[]> {
  try {
    const rows = await db
      .selectFrom("hwm_seo_audits")
      .selectAll()
      .where("website_id", "=", websiteId)
      .orderBy("started_at", "desc")
      .offset(0)
      .fetch(limit)
      .execute();
    return rows.map((r) => ({
      ...r,
      summary: parseJson<Record<string, unknown>>(r.summary),
    })) as SeoAuditRow[];
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "listRecentAudits"
    );
  }
}

export async function getAuditById(
  auditId: string
): Promise<SeoAuditRow | null> {
  try {
    const row = await db
      .selectFrom("hwm_seo_audits")
      .selectAll()
      .where("id", "=", auditId)
      .executeTakeFirst();
    if (!row) return null;
    return {
      ...row,
      summary: parseJson<Record<string, unknown>>(row.summary),
    } as SeoAuditRow;
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "getAuditById"
    );
  }
}

export async function getIssuesForAudit(
  auditId: string
): Promise<SeoIssue[]> {
  try {
    const rows = await db
      .selectFrom("hwm_seo_issues")
      .selectAll()
      .where("audit_id", "=", auditId)
      .orderBy("severity", "asc")
      .orderBy("category", "asc")
      .execute();
    // metadata is nvarchar(max) JSON — parse for each row.
    return rows.map((r) => ({
      ...r,
      metadata: parseJson<Record<string, unknown>>(r.metadata),
    })) as unknown as SeoIssue[];
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "getIssuesForAudit"
    );
  }
}

export async function listSeoOverview(): Promise<
  import("./seoData.supabase").SeoOverviewRow[]
> {
  type SeoOverviewRow = import("./seoData.supabase").SeoOverviewRow;

  try {
    // Single round-trip via a windowed query: for each active website
    // grab its two most-recent finished audits (latest + previous),
    // plus issue counts on the latest. The CTE keeps the query
    // legible; ROW_NUMBER() over (partition by website_id) is the
    // canonical "top-N per group" pattern.
    const rows = await sql<{
      website_id: string;
      website_name: string;
      base_url: string;
      audit_id: string | null;
      score: number | null;
      pages_scanned: number | null;
      target_environment: "live" | "staging" | null;
      started_at: string | null;
      finished_at: string | null;
      fail_count: number;
      warn_count: number;
      info_count: number;
      manual_count: number;
      pass_count: number;
      previous_score: number | null;
    }>`
      WITH ranked_audits AS (
        SELECT
          a.id,
          a.website_id,
          a.score,
          a.pages_scanned,
          a.target_environment,
          a.started_at,
          a.finished_at,
          ROW_NUMBER() OVER (PARTITION BY a.website_id ORDER BY a.started_at DESC) AS rn
        FROM dbo.hwm_seo_audits a
        WHERE a.status = 'done'
      ),
      latest AS (SELECT * FROM ranked_audits WHERE rn = 1),
      previous AS (SELECT website_id, score FROM ranked_audits WHERE rn = 2),
      issue_counts AS (
        SELECT
          audit_id,
          SUM(CASE WHEN severity = 'fail'   THEN 1 ELSE 0 END) AS fail_count,
          SUM(CASE WHEN severity = 'warn'   THEN 1 ELSE 0 END) AS warn_count,
          SUM(CASE WHEN severity = 'info'   THEN 1 ELSE 0 END) AS info_count,
          SUM(CASE WHEN severity = 'manual' THEN 1 ELSE 0 END) AS manual_count,
          SUM(CASE WHEN severity = 'pass'   THEN 1 ELSE 0 END) AS pass_count
        FROM dbo.hwm_seo_issues
        GROUP BY audit_id
      )
      SELECT
        w.id           AS website_id,
        w.name         AS website_name,
        w.base_url     AS base_url,
        l.id           AS audit_id,
        l.score        AS score,
        l.pages_scanned AS pages_scanned,
        l.target_environment AS target_environment,
        CONVERT(NVARCHAR(40), l.started_at, 127)  AS started_at,
        CONVERT(NVARCHAR(40), l.finished_at, 127) AS finished_at,
        COALESCE(c.fail_count,   0) AS fail_count,
        COALESCE(c.warn_count,   0) AS warn_count,
        COALESCE(c.info_count,   0) AS info_count,
        COALESCE(c.manual_count, 0) AS manual_count,
        COALESCE(c.pass_count,   0) AS pass_count,
        p.score        AS previous_score
      FROM dbo.hwm_websites w
      LEFT JOIN latest      l ON l.website_id = w.id
      LEFT JOIN previous    p ON p.website_id = w.id
      LEFT JOIN issue_counts c ON c.audit_id  = l.id
      WHERE w.is_active = 1
      ORDER BY
        CASE WHEN l.score IS NULL THEN 1 ELSE 0 END ASC,
        l.score ASC,
        w.name ASC
    `.execute(db);

    return rows.rows as SeoOverviewRow[];
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "listSeoOverview"
    );
  }
}

export async function listFinishedAuditsSince(
  sinceIso: string,
  limit = 20
): Promise<SeoAuditRow[]> {
  try {
    const rows = await db
      .selectFrom("hwm_seo_audits")
      .selectAll()
      .where("status", "in", ["done", "failed"])
      .where("finished_at", ">", sinceIso)
      .orderBy("finished_at", "desc")
      .offset(0)
      .fetch(limit)
      .execute();
    return rows.map((r) => ({
      ...r,
      summary: parseJson<Record<string, unknown>>(r.summary),
    })) as SeoAuditRow[];
  } catch (error) {
    throw pgError(
      error as { code?: string; message?: string },
      "listFinishedAuditsSince"
    );
  }
}
