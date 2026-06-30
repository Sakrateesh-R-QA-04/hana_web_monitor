import PDFDocument from "pdfkit";
import { format } from "date-fns";
import type {
  SeoAudit,
  SeoIssue,
  SeoSeverity,
  Website,
  Route,
} from "@/types/database";

/**
 * Palette — mirrors the HTML report reference (`custom-ai-report-sample_6.html`):
 * dark navy header band, stat cards with colored top accents, gradient issue
 * cards per severity, soft card backgrounds on slate-50.
 */
const C = {
  // neutrals
  hdr: "#0f172a",
  hdrSub: "#1e293b",
  txt: "#1e293b",
  muted: "#64748b",
  mutedLight: "#94a3b8",
  bdr: "#e2e8f0",
  card: "#f8fafc",
  page: "#f1f5f9",
  white: "#ffffff",

  // accents
  prim: "#1e40af",
  primDk: "#1e3a8a",
  primLt: "#dbeafe",
  primText: "#1e40af",

  // severity — solid + light bg + dark gradient stops
  fail: "#dc2626",
  failBg: "#fef2f2",
  failBdr: "#fecaca",
  failDark1: "#7f1d1d",
  failDark2: "#991b1b",
  failLight: "#fca5a5",

  warn: "#d97706",
  warnBg: "#fffbeb",
  warnBdr: "#fed7aa",
  warnDark1: "#78350f",
  warnDark2: "#b45309",
  warnLight: "#fcd34d",

  pass: "#16a34a",
  passBg: "#dcfce7",
  passBdr: "#bbf7d0",
  passDark1: "#14532d",
  passDark2: "#166534",
  passLight: "#bbf7d0",

  manual: "#7c3aed",
  manualBg: "#f5f3ff",
  manualBdr: "#ddd6fe",
  manualDark1: "#4c1d95",
  manualDark2: "#6d28d9",
  manualLight: "#ddd6fe",

  info: "#475569",
  infoBg: "#f1f5f9",
  infoBdr: "#cbd5e1",
  infoDark1: "#1e293b",
  infoDark2: "#334155",
  infoLight: "#cbd5e1",
};

type SevStyle = {
  label: string;
  solid: string;
  bg: string;
  bdr: string;
  dark1: string;
  dark2: string;
  light: string;
};

const SEV: Record<SeoSeverity, SevStyle> = {
  fail: {
    label: "FAIL",
    solid: C.fail,
    bg: C.failBg,
    bdr: C.failBdr,
    dark1: C.failDark1,
    dark2: C.failDark2,
    light: C.failLight,
  },
  warn: {
    label: "WARN",
    solid: C.warn,
    bg: C.warnBg,
    bdr: C.warnBdr,
    dark1: C.warnDark1,
    dark2: C.warnDark2,
    light: C.warnLight,
  },
  manual: {
    label: "MANUAL",
    solid: C.manual,
    bg: C.manualBg,
    bdr: C.manualBdr,
    dark1: C.manualDark1,
    dark2: C.manualDark2,
    light: C.manualLight,
  },
  info: {
    label: "INFO",
    solid: C.info,
    bg: C.infoBg,
    bdr: C.infoBdr,
    dark1: C.infoDark1,
    dark2: C.infoDark2,
    light: C.infoLight,
  },
  pass: {
    label: "PASS",
    solid: C.pass,
    bg: C.passBg,
    bdr: C.passBdr,
    dark1: C.passDark1,
    dark2: C.passDark2,
    light: C.passLight,
  },
};

const SEVERITY_ORDER: Record<SeoSeverity, number> = {
  fail: 0,
  warn: 1,
  manual: 2,
  info: 3,
  pass: 4,
};

// ---------- geometry ----------
const PAGE_MARGIN = 40;
const PAGE_WIDTH = 595.28; // A4
const CONTENT_WIDTH = PAGE_WIDTH - PAGE_MARGIN * 2;

export async function renderSeoAuditPdf(args: {
  website: Website;
  audit: SeoAudit;
  issues: SeoIssue[];
  routes: Pick<Route, "id" | "path">[];
  includedSeverities?: SeoSeverity[] | null;
}): Promise<Buffer> {
  const { website, audit, issues, routes, includedSeverities } = args;
  const routeMap = new Map(routes.map((r) => [r.id, r.path]));

  return await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: PAGE_MARGIN,
      bufferPages: true,
      info: {
        Title: `SEO report — ${website.name}`,
        Author: "Hana Web Monitoring System",
      },
    });

    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const counts: Record<SeoSeverity, number> = {
      fail: 0,
      warn: 0,
      manual: 0,
      info: 0,
      pass: 0,
    };
    for (const i of issues) counts[i.severity]++;
    const total = issues.length;

    // === 1. Dark navy header band ===
    drawHeaderBand(doc, website, audit);

    // === 2. Execution Summary section ===
    doc.y = 140;
    drawSectionTitle(doc, "Execution Summary", total, C.prim, C.primLt);
    drawStatGrid(doc, audit, counts);

    // === 3. Pass/Warn/Fail rate bars ===
    drawRateBars(doc, counts);

    // === 4. Audit Information ===
    drawSectionTitle(doc, "Audit Information", null, C.prim, C.primLt);
    drawInfoPanel(doc, website, audit, includedSeverities ?? null);

    // === 5. Findings by category ===
    const byCategory = new Map<string, SeoIssue[]>();
    for (const i of issues) {
      const arr = byCategory.get(i.category) ?? [];
      arr.push(i);
      byCategory.set(i.category, arr);
    }
    for (const arr of byCategory.values()) {
      arr.sort(
        (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]
      );
    }
    const categories = Array.from(byCategory.keys()).sort();

    if (categories.length > 0) {
      ensurePageSpace(doc, 80);
      drawSectionTitle(
        doc,
        "Findings by Category",
        categories.length,
        C.prim,
        C.primLt,
        "Category"
      );

      for (const cat of categories) {
        const catIssues = byCategory.get(cat) ?? [];
        drawCategoryBlock(doc, cat, catIssues, routeMap);
      }
    } else {
      doc
        .fillColor(C.muted)
        .font("Helvetica-Oblique")
        .fontSize(11)
        .text(
          "No issues match the selected filters.",
          PAGE_MARGIN,
          doc.y + 8,
          { width: CONTENT_WIDTH }
        );
    }

    // === 6. Footer + page numbers ===
    drawFooter(doc);

    doc.end();
  });
}

// ============================================================
// ---------- HEADER BAND -------------------------------------
// ============================================================
function drawHeaderBand(
  doc: PDFKit.PDFDocument,
  website: Website,
  audit: SeoAudit
) {
  const h = 110;
  // full-bleed dark band
  doc.save();
  doc.rect(0, 0, PAGE_WIDTH, h).fill(C.hdr);
  // subtle accent stripe along bottom
  doc.rect(0, h, PAGE_WIDTH, 3).fill(C.prim);
  doc.restore();

  // left: badge + title + subtitle
  const titleX = PAGE_MARGIN;
  const titleY = 26;

  // small colored badge ("SEO")
  doc.save();
  doc.roundedRect(titleX, titleY, 46, 20, 4).fill(C.prim);
  doc
    .fillColor(C.white)
    .font("Helvetica-Bold")
    .fontSize(10)
    .text("SEO", titleX, titleY + 5, { width: 46, align: "center" });
  doc.restore();

  doc
    .fillColor(C.white)
    .font("Helvetica-Bold")
    .fontSize(18)
    .text("Audit Report", titleX + 56, titleY - 2);

  doc
    .fillColor(C.mutedLight)
    .font("Helvetica")
    .fontSize(10)
    .text(
      `${website.name}  ·  ${website.base_url}`,
      titleX + 56,
      titleY + 20,
      { width: CONTENT_WIDTH - 56 }
    );

  // right: meta items (stacked)
  const metaY = 58;
  const metaItems: Array<[string, string]> = [
    [
      "Environment",
      (audit.target_environment ?? "live") === "staging" ? "Staging" : "Live",
    ],
    ["Audit Date", format(new Date(audit.started_at), "MMM d, yyyy")],
    ["Pages Scanned", String(audit.pages_scanned ?? 0)],
    [
      "Score",
      audit.score != null ? `${audit.score}/100` : "—",
    ],
  ];
  const colWidth = 92;
  const metaStartX =
    PAGE_WIDTH - PAGE_MARGIN - metaItems.length * colWidth;
  metaItems.forEach(([k, v], idx) => {
    const x = metaStartX + idx * colWidth;
    doc
      .fillColor(C.mutedLight)
      .font("Helvetica")
      .fontSize(8)
      .text(k.toUpperCase(), x, metaY, {
        width: colWidth - 8,
        characterSpacing: 0.5,
      });
    doc
      .fillColor(C.white)
      .font("Helvetica-Bold")
      .fontSize(12)
      .text(v, x, metaY + 12, { width: colWidth - 8 });
  });
}

// ============================================================
// ---------- SECTION TITLE -----------------------------------
// ============================================================
function drawSectionTitle(
  doc: PDFKit.PDFDocument,
  title: string,
  count: number | null,
  accent: string,
  accentBg: string,
  countLabel?: string
) {
  const y = doc.y + 16;
  // left border accent (4px)
  doc.rect(PAGE_MARGIN, y, 3, 16).fill(accent);

  doc
    .fillColor(C.prim)
    .font("Helvetica-Bold")
    .fontSize(12)
    .text(title, PAGE_MARGIN + 10, y + 1, { width: CONTENT_WIDTH - 120 });

  if (count != null) {
    let pillText: string;
    if (countLabel) {
      const plural =
        count === 1
          ? countLabel
          : countLabel.endsWith("y")
            ? `${countLabel.slice(0, -1)}ies`
            : `${countLabel}s`;
      pillText = `${count} ${plural}`;
    } else {
      pillText = `${count} total`;
    }
    doc.font("Helvetica-Bold").fontSize(9);
    const textWidth = doc.widthOfString(pillText);
    const pillW = textWidth + 16;
    const pillX = PAGE_MARGIN + CONTENT_WIDTH - pillW;
    const pillY = y;

    doc.save();
    doc.roundedRect(pillX, pillY, pillW, 16, 8).fill(accentBg);
    doc
      .fillColor(accent)
      .font("Helvetica-Bold")
      .fontSize(9)
      .text(pillText, pillX, pillY + 4, { width: pillW, align: "center" });
    doc.restore();
  }

  doc.y = y + 24;
}

// ============================================================
// ---------- STAT GRID ---------------------------------------
// ============================================================
function drawStatGrid(
  doc: PDFKit.PDFDocument,
  audit: SeoAudit,
  counts: Record<SeoSeverity, number>
) {
  const cards: Array<{
    label: string;
    value: string;
    accent: string;
    sub?: string;
  }> = [
    {
      label: "Score",
      value: audit.score != null ? String(audit.score) : "—",
      accent: C.prim,
      sub: audit.score != null ? "/ 100" : "not scored",
    },
    {
      label: "Fails",
      value: String(counts.fail),
      accent: C.fail,
      sub: "must-fix",
    },
    {
      label: "Warnings",
      value: String(counts.warn),
      accent: C.warn,
      sub: "should-fix",
    },
    {
      label: "Passes",
      value: String(counts.pass),
      accent: C.pass,
      sub: "rules met",
    },
    {
      label: "Manual",
      value: String(counts.manual),
      accent: C.manual,
      sub: "human review",
    },
  ];

  const gap = 8;
  const cardW = (CONTENT_WIDTH - gap * (cards.length - 1)) / cards.length;
  const cardH = 66;
  const y = doc.y;

  cards.forEach((c, idx) => {
    const x = PAGE_MARGIN + idx * (cardW + gap);
    // card shell
    doc.save();
    doc.roundedRect(x, y, cardW, cardH, 7).fillAndStroke(C.white, C.bdr);
    doc.restore();
    // colored top accent bar (3px)
    doc.save();
    doc
      .roundedRect(x + 0.5, y + 0.5, cardW - 1, 3, 2)
      .fill(c.accent);
    doc.restore();

    // big number
    doc
      .fillColor(c.accent)
      .font("Helvetica-Bold")
      .fontSize(22)
      .text(c.value, x, y + 12, { width: cardW, align: "center" });

    // label
    doc
      .fillColor(C.muted)
      .font("Helvetica-Bold")
      .fontSize(8)
      .text(c.label.toUpperCase(), x, y + 40, {
        width: cardW,
        align: "center",
        characterSpacing: 0.6,
      });

    if (c.sub) {
      doc
        .fillColor(C.mutedLight)
        .font("Helvetica")
        .fontSize(7.5)
        .text(c.sub, x, y + 52, { width: cardW, align: "center" });
    }
  });

  doc.y = y + cardH;
}

// ============================================================
// ---------- RATE BARS ---------------------------------------
// ============================================================
function drawRateBars(
  doc: PDFKit.PDFDocument,
  counts: Record<SeoSeverity, number>
) {
  const scored = counts.fail + counts.warn + counts.pass;
  if (scored === 0) return;

  const y = doc.y + 16;
  const boxH = 86;
  doc.save();
  doc
    .roundedRect(PAGE_MARGIN, y, CONTENT_WIDTH, boxH, 7)
    .fillAndStroke(C.white, C.bdr);
  doc.restore();

  doc
    .fillColor(C.prim)
    .font("Helvetica-Bold")
    .fontSize(10)
    .text("Pass / Warn / Fail Ratio", PAGE_MARGIN + 14, y + 11);

  const passPct = Math.round((counts.pass / scored) * 100);
  const warnPct = Math.round((counts.warn / scored) * 100);
  const failPct = Math.max(0, 100 - passPct - warnPct);
  const primaryRate = passPct >= 80 ? C.pass : passPct >= 50 ? C.warn : C.fail;
  const rateLabel = `${passPct}% Pass Rate`;
  doc.font("Helvetica-Bold").fontSize(11);
  const rateLabelWidth = doc.widthOfString(rateLabel);
  doc
    .fillColor(primaryRate)
    .text(
      rateLabel,
      PAGE_MARGIN + CONTENT_WIDTH - 14 - rateLabelWidth,
      y + 10
    );

  const rows: Array<[string, number, string]> = [
    ["Passed", passPct, C.pass],
    ["Warnings", warnPct, C.warn],
    ["Failed", failPct, C.fail],
  ];

  const rowY0 = y + 32;
  const rowGap = 16;
  const labelX = PAGE_MARGIN + 14;
  const labelW = 58;
  const pctW = 34;
  const trackX = labelX + labelW + 10;
  const trackW = CONTENT_WIDTH - 14 - labelW - 10 - pctW - 18;
  const trackH = 9;

  rows.forEach((r, idx) => {
    const ry = rowY0 + idx * rowGap;
    // label
    doc
      .fillColor(C.muted)
      .font("Helvetica-Bold")
      .fontSize(9)
      .text(r[0], labelX, ry + 0.5, { width: labelW, align: "right" });
    // track
    doc.save();
    doc.roundedRect(trackX, ry, trackW, trackH, trackH / 2).fill(C.page);
    doc.restore();
    // fill
    const fillW = Math.max(0, Math.min(1, r[1] / 100)) * trackW;
    if (fillW > 0) {
      doc.save();
      doc
        .roundedRect(trackX, ry, fillW, trackH, trackH / 2)
        .fill(r[2]);
      doc.restore();
    }
    // pct
    doc
      .fillColor(r[2])
      .font("Helvetica-Bold")
      .fontSize(9)
      .text(`${r[1]}%`, trackX + trackW + 6, ry + 0.5, {
        width: pctW,
        align: "right",
      });
  });

  doc.y = y + boxH;
}

// ============================================================
// ---------- INFO PANEL --------------------------------------
// ============================================================
function drawInfoPanel(
  doc: PDFKit.PDFDocument,
  website: Website,
  audit: SeoAudit,
  includedSeverities: SeoSeverity[] | null
) {
  const rows: Array<[string, string]> = [
    ["Website", website.name],
    ["URL", audit.target_url ?? website.base_url],
    [
      "Environment",
      (audit.target_environment ?? "live") === "staging" ? "Staging" : "Live",
    ],
    ["Audit ID", audit.id],
    ["Started", format(new Date(audit.started_at), "MMM d, yyyy 'at' HH:mm")],
    [
      "Completed",
      audit.finished_at
        ? format(new Date(audit.finished_at), "MMM d, yyyy 'at' HH:mm")
        : "—",
    ],
    ["Pages scanned", String(audit.pages_scanned ?? 0)],
    ["Status", (audit.status ?? "").toUpperCase()],
  ];
  if (includedSeverities && includedSeverities.length > 0) {
    rows.push([
      "Filtered to",
      includedSeverities.map((s) => SEV[s].label).join(", "),
    ]);
  }

  const y = doc.y;
  const labelW = 130;
  const rowH = 22;
  const tableH = rows.length * rowH;

  doc.save();
  doc
    .roundedRect(PAGE_MARGIN, y, CONTENT_WIDTH, tableH, 7)
    .fillAndStroke(C.white, C.bdr);
  doc.restore();

  rows.forEach((r, idx) => {
    const ry = y + idx * rowH;
    // label background
    doc.save();
    if (idx === 0) {
      // round only top-left corner — approximate with a rectangle minus top overhang
      doc.rect(PAGE_MARGIN + 0.5, ry + 0.5, labelW, rowH - 0.5).fill(C.card);
    } else if (idx === rows.length - 1) {
      doc
        .rect(PAGE_MARGIN + 0.5, ry, labelW, rowH - 0.5)
        .fill(C.card);
    } else {
      doc.rect(PAGE_MARGIN + 0.5, ry, labelW, rowH).fill(C.card);
    }
    doc.restore();

    // divider line (except last)
    if (idx < rows.length - 1) {
      doc
        .moveTo(PAGE_MARGIN + 6, ry + rowH)
        .lineTo(PAGE_MARGIN + CONTENT_WIDTH - 6, ry + rowH)
        .lineWidth(0.5)
        .strokeColor(C.bdr)
        .stroke();
    }

    // label
    doc
      .fillColor(C.muted)
      .font("Helvetica-Bold")
      .fontSize(9)
      .text(r[0], PAGE_MARGIN + 12, ry + 7, { width: labelW - 16 });

    // value
    doc
      .fillColor(C.txt)
      .font("Helvetica")
      .fontSize(10)
      .text(r[1], PAGE_MARGIN + labelW + 12, ry + 6, {
        width: CONTENT_WIDTH - labelW - 24,
        ellipsis: true,
        height: rowH - 6,
      });
  });

  doc.y = y + tableH;
}

// ============================================================
// ---------- CATEGORY BLOCK ----------------------------------
// ============================================================
function drawCategoryBlock(
  doc: PDFKit.PDFDocument,
  category: string,
  issues: SeoIssue[],
  routeMap: Map<string, string>
) {
  // Guard against drawing an empty section. When a filter removes
  // every issue from a category, callers should already skip the
  // block — but belt-and-braces in case they don't.
  if (issues.length === 0) return;

  // category counts
  const counts: Record<SeoSeverity, number> = {
    fail: 0,
    warn: 0,
    manual: 0,
    info: 0,
    pass: 0,
  };
  for (const i of issues) counts[i.severity]++;

  // ── Blank-page fix ─────────────────────────────────────────────
  // Measure the first issue's total height, then ensure space for
  // the category header + that first card together. Otherwise the
  // header drew at the bottom of one page and the card pushed to
  // the next, producing a near-empty page with just a header bar.
  //
  // For subsequent cards we still let `drawIssueCard` page-break
  // on its own — orphaning a single card on its own page is OK,
  // orphaning the category bar is not.
  const firstCardH = measureIssueCardHeight(doc, issues[0]);
  const headH = 36;
  const blockMin = 10 + headH + 8 + firstCardH + 12;
  ensurePageSpace(doc, blockMin);
  const y = doc.y + 10;

  // category header bar: dark primary background
  doc.save();
  doc.roundedRect(PAGE_MARGIN, y, CONTENT_WIDTH, headH, 7).fill(C.primDk);
  // bottom-only flat so cards below meet flush — overdraw a thin rect
  doc.restore();

  // category name
  doc
    .fillColor(C.white)
    .font("Helvetica-Bold")
    .fontSize(12)
    .text(category, PAGE_MARGIN + 14, y + 11, {
      width: CONTENT_WIDTH - 300,
    });

  // mini chips (counts) on right
  const chipOrder: SeoSeverity[] = ["fail", "warn", "pass", "manual", "info"];
  const visibleChips = chipOrder.filter((s) => counts[s] > 0);
  let chipX = PAGE_MARGIN + CONTENT_WIDTH - 14;
  const chipY = y + 10;
  const chipH = 16;
  doc.font("Helvetica-Bold").fontSize(8);
  for (let i = visibleChips.length - 1; i >= 0; i--) {
    const s = visibleChips[i];
    const txt = `${counts[s]} ${SEV[s].label}`;
    const w = doc.widthOfString(txt) + 14;
    chipX -= w;
    doc.save();
    doc.roundedRect(chipX, chipY, w, chipH, chipH / 2).fill(SEV[s].bg);
    doc.restore();
    doc
      .fillColor(SEV[s].solid)
      .font("Helvetica-Bold")
      .fontSize(8)
      .text(txt, chipX, chipY + 4.5, {
        width: w,
        align: "center",
        characterSpacing: 0.4,
      });
    chipX -= 6;
  }

  doc.y = y + headH + 8;

  // issue cards
  for (const issue of issues) {
    drawIssueCard(doc, issue, routeMap);
  }

  doc.y += 4;
}

// ============================================================
// ---------- ISSUE CARD --------------------------------------
// ============================================================
type MetaRow = {
  label: string;
  value: string;
  mono?: boolean;
  accent?: string; // optional accent color for label
};

function buildIssueRows(issue: SeoIssue): MetaRow[] {
  const rows: MetaRow[] = [];
  const m = issue.metadata ?? {};

  if (issue.detail) {
    rows.push({ label: "Summary", value: issue.detail });
  }
  if (m.current_value) {
    rows.push({
      label: "What we found",
      value: m.current_value,
      accent: C.fail,
    });
  }
  if (m.expected_value) {
    rows.push({
      label: "What it should be",
      value: m.expected_value,
      accent: C.pass,
    });
  }
  if (m.location) {
    rows.push({ label: "Where", value: m.location, mono: true });
  }
  if (m.evidence) {
    rows.push({ label: "Evidence", value: m.evidence, mono: true });
  }
  if (m.fix) {
    rows.push({ label: "How to fix", value: m.fix, accent: C.prim });
  }
  if (m.why) {
    rows.push({ label: "Why this matters", value: m.why });
  }
  if (m.reference_url) {
    rows.push({ label: "Reference", value: m.reference_url, mono: true });
  }

  return rows;
}

function drawIssueCard(
  doc: PDFKit.PDFDocument,
  issue: SeoIssue,
  routeMap: Map<string, string>
) {
  const sev = SEV[issue.severity];
  const routePath = issue.route_id
    ? routeMap.get(issue.route_id) ?? "—"
    : "(site-level)";

  const titleWidth = CONTENT_WIDTH - 28 - 70; // title column width in header
  const titleHeight = measureTextHeight(doc, issue.title, {
    font: "Helvetica-Bold",
    size: 11,
    width: titleWidth,
  });
  const headH = Math.max(40, 18 + titleHeight + 12);

  // body: structured metadata rows
  const pad = 14;
  const labelFontSize = 7.5;
  const valueFontSize = 9;
  const labelGap = 3;
  const rowGap = 8;
  const bodyInner = CONTENT_WIDTH - pad * 2;
  const rows = buildIssueRows(issue);

  const rowHeights = rows.map((r) => {
    const vh = measureTextHeight(doc, r.value, {
      font: r.mono ? "Courier" : "Helvetica",
      size: valueFontSize,
      width: bodyInner,
    });
    return labelFontSize + labelGap + vh;
  });
  const bodyContentH = rowHeights.reduce((a, b) => a + b, 0) +
    (rows.length > 0 ? rowGap * (rows.length - 1) : 0);
  const bodyH = rows.length > 0 ? 12 + bodyContentH + 12 : 0;

  const totalH = headH + bodyH;
  ensurePageSpace(doc, totalH + 12);

  const y = doc.y;

  // outer card shell with severity border
  doc.save();
  doc
    .roundedRect(PAGE_MARGIN, y, CONTENT_WIDTH, totalH, 8)
    .fillAndStroke(C.white, sev.bdr);
  doc.restore();

  // gradient header band using linearGradient
  doc.save();
  const grad = doc.linearGradient(
    PAGE_MARGIN,
    y,
    PAGE_MARGIN + CONTENT_WIDTH,
    y + headH
  );
  grad.stop(0, sev.dark1).stop(1, sev.dark2);
  doc
    .roundedRect(PAGE_MARGIN, y, CONTENT_WIDTH, headH, 8)
    .fill(grad);
  doc
    .rect(PAGE_MARGIN, y + headH - 8, CONTENT_WIDTH, 8)
    .fill(grad);
  doc.restore();

  // severity label badge (top-right) — solid white pill with colored text
  const badgeTxt = sev.label;
  doc.font("Helvetica-Bold").fontSize(8.5);
  const badgeW = doc.widthOfString(badgeTxt) + 16;
  const badgeX = PAGE_MARGIN + CONTENT_WIDTH - 14 - badgeW;
  const badgeY = y + 11;
  doc.save();
  doc.roundedRect(badgeX, badgeY, badgeW, 15, 7.5).fill(C.white);
  doc.restore();
  doc
    .fillColor(sev.solid)
    .text(badgeTxt, badgeX, badgeY + 3.5, {
      width: badgeW,
      align: "center",
      characterSpacing: 0.6,
    });

  // issue title (white, bold) — inside header
  doc
    .fillColor(C.white)
    .font("Helvetica-Bold")
    .fontSize(11)
    .text(issue.title, PAGE_MARGIN + 14, y + 10, { width: titleWidth });

  // sub-line: route + rule id
  const subY = y + 10 + titleHeight + 3;
  doc
    .fillColor(sev.light)
    .font("Helvetica")
    .fontSize(8.5)
    .text(
      `Route: ${routePath}   ·   Rule: ${issue.rule}`,
      PAGE_MARGIN + 14,
      subY,
      { width: titleWidth }
    );

  // body — render structured metadata rows
  if (rows.length > 0) {
    const bodyY = y + headH;
    let cursorY = bodyY + 12;
    rows.forEach((r, idx) => {
      const labelColor = r.accent ?? C.muted;
      doc
        .fillColor(labelColor)
        .font("Helvetica-Bold")
        .fontSize(labelFontSize)
        .text(r.label.toUpperCase(), PAGE_MARGIN + pad, cursorY, {
          width: bodyInner,
          characterSpacing: 0.7,
        });
      cursorY += labelFontSize + labelGap;
      doc
        .fillColor(C.txt)
        .font(r.mono ? "Courier" : "Helvetica")
        .fontSize(valueFontSize)
        .text(r.value, PAGE_MARGIN + pad, cursorY, {
          width: bodyInner,
        });
      cursorY += rowHeights[idx] - (labelFontSize + labelGap);
      if (idx < rows.length - 1) cursorY += rowGap;
    });
  }

  doc.y = y + totalH + 6;
}

// ============================================================
// ---------- FOOTER / PAGE NUMBERS ---------------------------
// ============================================================
function drawFooter(doc: PDFKit.PDFDocument) {
  // Capture the total page count BEFORE the loop, in case anything
  // does paginate — we always want "Page N of <original-total>".
  const range = doc.bufferedPageRange();
  const totalPages = range.count;

  for (let i = range.start; i < range.start + totalPages; i++) {
    doc.switchToPage(i);

    // ── Blank-page fix ──────────────────────────────────────────
    // PDFKit's text() runs a pre-pagination check
    // (`pdfkit.js` line 3082-3085):
    //
    //   const nextY = doc.y + doc.currentLineHeight(true);
    //   if (doc.y > maxY || nextY > maxY) {
    //     this.nextSection();   // → addPage()
    //   }
    //
    // …where `maxY = page.height - page.margins.bottom`. Because our
    // footer baseline (`footerY = page.height - 24`) sits BELOW that
    // bottom margin (40px by default), every footer text() call
    // tripped the check and appended a fresh page. With two text
    // calls per page × 15 body pages, the report grew by 30 blank
    // pages.
    //
    // Workaround: pin doc.y to the footer baseline AND temporarily
    // expand the printable area to the full page height by zeroing
    // `margins.bottom`. We restore it after the footer is drawn so
    // any subsequent rendering (none today, but be defensive) gets
    // the original geometry back.
    const origBottomMargin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;

    const footerY = doc.page.height - 24;

    // divider
    doc
      .moveTo(PAGE_MARGIN, footerY - 6)
      .lineTo(PAGE_WIDTH - PAGE_MARGIN, footerY - 6)
      .lineWidth(0.5)
      .strokeColor(C.bdr)
      .stroke();

    doc.y = footerY;
    doc
      .fillColor(C.muted)
      .font("Helvetica")
      .fontSize(8)
      .text(
        "Hana Web Monitoring System — SEO Audit Report",
        PAGE_MARGIN,
        footerY,
        {
          width: CONTENT_WIDTH / 2,
          lineBreak: false,
        }
      );

    doc.y = footerY;
    doc
      .fillColor(C.muted)
      .font("Helvetica")
      .fontSize(8)
      .text(
        `Page ${i - range.start + 1} of ${totalPages}`,
        PAGE_MARGIN + CONTENT_WIDTH / 2,
        footerY,
        {
          width: CONTENT_WIDTH / 2,
          align: "right",
          lineBreak: false,
        }
      );

    doc.page.margins.bottom = origBottomMargin;
  }
}

// ============================================================
// ---------- HELPERS -----------------------------------------
// ============================================================
function ensurePageSpace(doc: PDFKit.PDFDocument, need: number) {
  // Reserve room for the footer (24px bar + 6px divider gap = ~30px).
  const bottom = doc.page.height - PAGE_MARGIN - 30;
  // Don't ask for more space than a fresh page can possibly hold —
  // otherwise we'd repeatedly addPage() and leave near-blank pages
  // behind a card that's larger than A4. Cap `need` to the usable
  // page height so an overflow falls onto the next page once and stops.
  const usable = bottom - PAGE_MARGIN;
  const effectiveNeed = Math.min(need, usable);
  if (doc.y + effectiveNeed > bottom) doc.addPage();
}

function measureTextHeight(
  doc: PDFKit.PDFDocument,
  text: string,
  opts: { font: string; size: number; width: number }
): number {
  doc.save();
  doc.font(opts.font).fontSize(opts.size);
  const h = doc.heightOfString(text || " ", { width: opts.width });
  doc.restore();
  return h;
}

/**
 * Predicts the total vertical pixels a `drawIssueCard` call will
 * consume. Used by `drawCategoryBlock` to keep the category header
 * and its first card on the same page — without this measurement,
 * the header drew at the bottom of one page and the card pushed
 * to the next, producing a near-blank page with just a header bar.
 *
 * Mirrors the geometry inside drawIssueCard exactly; keep them in
 * sync if the card layout ever changes.
 */
function measureIssueCardHeight(
  doc: PDFKit.PDFDocument,
  issue: SeoIssue
): number {
  const titleWidth = CONTENT_WIDTH - 28 - 70;
  const titleHeight = measureTextHeight(doc, issue.title, {
    font: "Helvetica-Bold",
    size: 11,
    width: titleWidth,
  });
  const headH = Math.max(40, 18 + titleHeight + 12);

  const pad = 14;
  const labelFontSize = 7.5;
  const valueFontSize = 9;
  const labelGap = 3;
  const rowGap = 8;
  const bodyInner = CONTENT_WIDTH - pad * 2;
  const rows = buildIssueRows(issue);
  const rowHeights = rows.map((r) => {
    const vh = measureTextHeight(doc, r.value, {
      font: r.mono ? "Courier" : "Helvetica",
      size: valueFontSize,
      width: bodyInner,
    });
    return labelFontSize + labelGap + vh;
  });
  const bodyContentH =
    rowHeights.reduce((a, b) => a + b, 0) +
    (rows.length > 0 ? rowGap * (rows.length - 1) : 0);
  const bodyH = rows.length > 0 ? 12 + bodyContentH + 12 : 0;
  return headH + bodyH;
}
