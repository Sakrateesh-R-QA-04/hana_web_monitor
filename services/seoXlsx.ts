/**
 * SEO audit XLSX exporter.
 *
 * Produces a styled workbook with two sheets:
 *   1. Summary       — audit metadata + per-severity counts + score bands
 *   2. Findings      — every (filtered) issue as one row, sortable / pivotable
 *                      in Excel/Sheets without further massaging
 *
 * Mirrors the PDF report's filter semantics — the `?include=`
 * severities applied by the API route arrive here pre-filtered, so
 * we just render whatever rows we're given.
 *
 * Why exceljs over the more popular `xlsx` (SheetJS) package:
 *   * Native cell styling (colors, fonts, borders) without the
 *     SheetJS "pro" upgrade.
 *   * Streams to a Buffer, fits the same Response.body shape as
 *     the PDF route.
 *   * Maintained, no native bindings (works on every host).
 */
import ExcelJS from "exceljs";
import { format } from "date-fns";
import type {
  SeoAudit,
  SeoIssue,
  SeoSeverity,
  Website,
  Route,
} from "@/types/database";

// Color tokens — kept loosely in sync with the PDF palette so the
// two reports feel like the same product.
const C = {
  headerBg: "FF1E3A8A",
  headerFg: "FFFFFFFF",
  zebra: "FFF8FAFC",
  bdr: "FFE2E8F0",
  failBg: "FFFEE2E2",
  failFg: "FF991B1B",
  warnBg: "FFFEF3C7",
  warnFg: "FF92400E",
  manualBg: "FFEDE9FE",
  manualFg: "FF5B21B6",
  infoBg: "FFE2E8F0",
  infoFg: "FF334155",
  passBg: "FFDCFCE7",
  passFg: "FF166534",
  muted: "FF64748B",
  text: "FF1E293B",
};

const SEV_STYLE: Record<SeoSeverity, { bg: string; fg: string; label: string }> = {
  fail: { bg: C.failBg, fg: C.failFg, label: "Fail" },
  warn: { bg: C.warnBg, fg: C.warnFg, label: "Warn" },
  manual: { bg: C.manualBg, fg: C.manualFg, label: "Manual" },
  info: { bg: C.infoBg, fg: C.infoFg, label: "Info" },
  pass: { bg: C.passBg, fg: C.passFg, label: "Pass" },
};

interface RenderArgs {
  website: Website;
  audit: SeoAudit;
  issues: SeoIssue[];
  routes: Pick<Route, "id" | "path">[];
  includedSeverities: SeoSeverity[] | null;
}

export async function renderSeoAuditXlsx(args: RenderArgs): Promise<Buffer> {
  const { website, audit, issues, routes, includedSeverities } = args;
  const routeMap = new Map(routes.map((r) => [r.id, r.path]));

  const wb = new ExcelJS.Workbook();
  wb.creator = "Hana Web Monitoring System";
  wb.created = new Date();
  wb.title = `SEO report — ${website.name}`;

  // Counts (computed from the same filtered list the user is exporting)
  const counts: Record<SeoSeverity, number> = {
    fail: 0,
    warn: 0,
    manual: 0,
    info: 0,
    pass: 0,
  };
  for (const i of issues) counts[i.severity]++;

  buildSummarySheet(wb, website, audit, counts, issues.length, includedSeverities);
  buildFindingsSheet(wb, issues, routeMap);

  // exceljs returns a Uint8Array-ish; cast to Buffer for the Response.
  const arr = await wb.xlsx.writeBuffer();
  return Buffer.from(arr as ArrayBuffer);
}

// ── Summary sheet ────────────────────────────────────────────────────
function buildSummarySheet(
  wb: ExcelJS.Workbook,
  website: Website,
  audit: SeoAudit,
  counts: Record<SeoSeverity, number>,
  totalIssues: number,
  includedSeverities: SeoSeverity[] | null
) {
  const ws = wb.addWorksheet("Summary", {
    properties: { tabColor: { argb: C.headerBg } },
    views: [{ showGridLines: false }],
  });

  ws.columns = [
    { width: 30 },
    { width: 55 },
  ];

  // Title row
  const titleRow = ws.addRow([`SEO Report — ${website.name}`, ""]);
  titleRow.font = { size: 16, bold: true, color: { argb: C.text } };
  titleRow.height = 28;
  ws.mergeCells(titleRow.number, 1, titleRow.number, 2);

  const subtitleRow = ws.addRow([
    `Generated ${format(new Date(), "MMM d, yyyy 'at' HH:mm")}`,
    "",
  ]);
  subtitleRow.font = { size: 10, color: { argb: C.muted }, italic: true };
  ws.mergeCells(subtitleRow.number, 1, subtitleRow.number, 2);

  ws.addRow([]); // spacer

  // ── Audit metadata
  addSectionHeader(ws, "Audit Information");
  addKvRow(ws, "Website", website.name);
  addKvRow(ws, "Base URL", website.base_url);
  if (website.staging_url) addKvRow(ws, "Staging URL", website.staging_url);
  addKvRow(ws, "Environment", audit.target_environment);
  if (audit.target_url) addKvRow(ws, "Target URL", audit.target_url);
  addKvRow(
    ws,
    "Audit started",
    format(new Date(audit.started_at), "MMM d, yyyy HH:mm:ss")
  );
  if (audit.finished_at) {
    addKvRow(
      ws,
      "Audit finished",
      format(new Date(audit.finished_at), "MMM d, yyyy HH:mm:ss")
    );
  }
  addKvRow(ws, "Status", audit.status.toUpperCase());
  addKvRow(ws, "Pages scanned", String(audit.pages_scanned));
  addKvRow(ws, "Score", audit.score != null ? `${audit.score} / 100` : "—");
  if (includedSeverities && includedSeverities.length > 0) {
    addKvRow(
      ws,
      "Filter applied",
      includedSeverities.map((s) => SEV_STYLE[s].label).join(", ")
    );
  }

  ws.addRow([]);
  ws.addRow([]);

  // ── Severity breakdown
  addSectionHeader(ws, "Findings Summary");
  const headerRow = ws.addRow(["Severity", "Count"]);
  headerRow.font = { bold: true, color: { argb: C.headerFg } };
  headerRow.eachCell((cell) => {
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: C.headerBg },
    };
    cell.alignment = { vertical: "middle", horizontal: "left" };
    cell.border = thinBorder();
  });

  const order: SeoSeverity[] = ["fail", "warn", "manual", "info", "pass"];
  for (const sev of order) {
    const style = SEV_STYLE[sev];
    const row = ws.addRow([style.label, counts[sev]]);
    row.getCell(1).fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: style.bg },
    };
    row.getCell(1).font = { bold: true, color: { argb: style.fg } };
    row.getCell(2).font = { bold: true };
    row.eachCell((cell) => {
      cell.border = thinBorder();
      cell.alignment = { vertical: "middle" };
    });
  }
  const totalRow = ws.addRow(["Total issues", totalIssues]);
  totalRow.font = { bold: true };
  totalRow.eachCell((cell) => {
    cell.border = thinBorder();
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: C.zebra },
    };
  });
}

// ── Findings sheet ───────────────────────────────────────────────────
function buildFindingsSheet(
  wb: ExcelJS.Workbook,
  issues: SeoIssue[],
  routeMap: Map<string, string>
) {
  const ws = wb.addWorksheet("Findings", {
    views: [{ state: "frozen", ySplit: 1, showGridLines: false }],
  });

  ws.columns = [
    { header: "Severity", key: "severity", width: 12 },
    { header: "Category", key: "category", width: 22 },
    { header: "Rule", key: "rule", width: 28 },
    { header: "Title", key: "title", width: 60 },
    { header: "Route", key: "route", width: 40 },
    { header: "Detail", key: "detail", width: 60 },
    { header: "What we found", key: "current_value", width: 40 },
    { header: "What it should be", key: "expected_value", width: 40 },
    { header: "Location", key: "location", width: 35 },
    { header: "Evidence", key: "evidence", width: 50 },
    { header: "How to fix", key: "fix", width: 50 },
    { header: "Why this matters", key: "why", width: 50 },
    { header: "Reference", key: "reference_url", width: 35 },
  ];

  // Style the header row
  const hdr = ws.getRow(1);
  hdr.height = 22;
  hdr.font = { bold: true, color: { argb: C.headerFg } };
  hdr.eachCell((cell) => {
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: C.headerBg },
    };
    cell.alignment = { vertical: "middle", horizontal: "left", wrapText: true };
    cell.border = thinBorder();
  });

  if (issues.length === 0) {
    const row = ws.addRow([
      "—",
      "—",
      "—",
      "No findings match the selected filter.",
    ]);
    row.font = { italic: true, color: { argb: C.muted } };
    return;
  }

  // Sort: by severity (worst first), then category, then rule
  const ORDER: Record<SeoSeverity, number> = {
    fail: 0,
    warn: 1,
    manual: 2,
    info: 3,
    pass: 4,
  };
  const sorted = [...issues].sort((a, b) => {
    const sd = ORDER[a.severity] - ORDER[b.severity];
    if (sd !== 0) return sd;
    const cd = a.category.localeCompare(b.category);
    if (cd !== 0) return cd;
    return a.rule.localeCompare(b.rule);
  });

  let rowIdx = 1; // index into the data rows for zebra striping
  for (const issue of sorted) {
    const m = issue.metadata ?? {};
    const route = issue.route_id
      ? routeMap.get(issue.route_id) ?? "—"
      : "(site-level)";
    const row = ws.addRow({
      severity: SEV_STYLE[issue.severity].label,
      category: issue.category,
      rule: issue.rule,
      title: issue.title,
      route,
      detail: issue.detail ?? "",
      current_value: m.current_value ?? "",
      expected_value: m.expected_value ?? "",
      location: m.location ?? "",
      evidence: m.evidence ?? "",
      fix: m.fix ?? "",
      why: m.why ?? "",
      reference_url: m.reference_url ?? "",
    });

    const style = SEV_STYLE[issue.severity];
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.alignment = {
        vertical: "top",
        horizontal: colNumber === 1 ? "center" : "left",
        wrapText: true,
      };
      cell.border = thinBorder();
      if (colNumber === 1) {
        // Severity badge
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: style.bg },
        };
        cell.font = { bold: true, color: { argb: style.fg } };
      } else if (rowIdx % 2 === 0) {
        // Zebra striping
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: C.zebra },
        };
      }
    });
    rowIdx++;
  }

  // Auto-filter so the user can slice on severity / category in Excel
  ws.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: ws.rowCount, column: ws.columnCount },
  };
}

// ── helpers ──────────────────────────────────────────────────────────
function addSectionHeader(ws: ExcelJS.Worksheet, label: string) {
  const row = ws.addRow([label, ""]);
  row.font = { bold: true, size: 12, color: { argb: C.headerBg } };
  ws.mergeCells(row.number, 1, row.number, 2);
  row.getCell(1).border = {
    bottom: { style: "medium", color: { argb: C.headerBg } },
  };
}

function addKvRow(ws: ExcelJS.Worksheet, label: string, value: string) {
  const row = ws.addRow([label, value]);
  row.getCell(1).font = { bold: true, color: { argb: C.muted } };
  row.getCell(1).alignment = { vertical: "top" };
  row.getCell(2).alignment = { vertical: "top", wrapText: true };
}

function thinBorder(): Partial<ExcelJS.Borders> {
  return {
    top: { style: "thin", color: { argb: C.bdr } },
    bottom: { style: "thin", color: { argb: C.bdr } },
    left: { style: "thin", color: { argb: C.bdr } },
    right: { style: "thin", color: { argb: C.bdr } },
  };
}
