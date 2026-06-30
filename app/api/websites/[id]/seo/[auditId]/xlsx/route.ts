/**
 * GET /api/websites/[id]/seo/[auditId]/xlsx[?include=fail,warn,...]
 *
 * Streams a styled Excel workbook of an SEO audit's findings.
 * Mirrors the PDF route's filter semantics — `?include=fail,warn`
 * narrows the rows to the selected severities; omit it for the
 * complete report.
 */
import { NextResponse } from "next/server";
import { requireApiAuth } from "@/lib/auth";
import { getAuditById, getIssuesForAudit } from "@/services/seo";
import { getWebsite } from "@/services/websites";
import { listRoutes } from "@/services/routes";
import { renderSeoAuditXlsx } from "@/services/seoXlsx";
import type { SeoSeverity } from "@/types/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string; auditId: string }> };

const VALID_SEVERITIES: SeoSeverity[] = [
  "fail",
  "warn",
  "manual",
  "info",
  "pass",
];

export async function GET(req: Request, props: Ctx) {
  const params = await props.params;
  try {
    const unauth = await requireApiAuth();
    if (unauth) return unauth;

    const website = await getWebsite(params.id);
    if (!website)
      return NextResponse.json({ error: "Not found" }, { status: 404 });

    const audit = await getAuditById(params.auditId);
    if (!audit || audit.website_id !== website.id) {
      return NextResponse.json({ error: "Audit not found" }, { status: 404 });
    }

    const [allIssues, routes] = await Promise.all([
      getIssuesForAudit(audit.id),
      listRoutes(website.id),
    ]);

    const url = new URL(req.url);
    const includeRaw = url.searchParams.get("include");
    let include: Set<SeoSeverity> | null = null;
    if (includeRaw) {
      const parsed = includeRaw
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter((s): s is SeoSeverity =>
          VALID_SEVERITIES.includes(s as SeoSeverity)
        );
      if (parsed.length > 0) include = new Set(parsed);
    }
    const issues = include
      ? allIssues.filter((i) => include!.has(i.severity))
      : allIssues;

    const xlsx = await renderSeoAuditXlsx({
      website,
      audit,
      issues,
      routes,
      includedSeverities: include ? Array.from(include) : null,
    });

    const safeName = website.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
    const stamp = audit.started_at.slice(0, 10);
    const scope = include ? `-${Array.from(include).sort().join("-")}` : "";
    const filename = `seo-${safeName}-${stamp}${scope}.xlsx`;

    return new Response(xlsx as BodyInit, {
      status: 200,
      headers: {
        "content-type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "content-disposition": `attachment; filename="${filename}"`,
        "cache-control": "no-store",
      },
    });
  } catch (e: any) {
    return NextResponse.json(
      { error: e?.message ?? "Failed to generate XLSX" },
      { status: 500 }
    );
  }
}
