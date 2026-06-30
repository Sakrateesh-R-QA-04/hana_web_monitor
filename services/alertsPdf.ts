import PDFDocument from "pdfkit";
import { format } from "date-fns";
import type { Alert, Route, Website } from "@/types/database";

/**
 * Visual language mirrors `services/seoPdf.ts` — same navy header band,
 * card-based stat grid, rounded section blocks — so the two exports look
 * like they come from the same product.
 */
const C = {
  hdr: "#0f172a",
  txt: "#1e293b",
  muted: "#64748b",
  mutedLight: "#94a3b8",
  bdr: "#e2e8f0",
  card: "#f8fafc",
  page: "#f1f5f9",
  white: "#ffffff",

  prim: "#1e40af",
  primLt: "#dbeafe",

  down: "#dc2626",
  downBg: "#fef2f2",
  downBdr: "#fecaca",

  up: "#16a34a",
  upBg: "#dcfce7",
  upBdr: "#bbf7d0",
};

type AlertExportRow = {
  alert: Alert;
  site: Pick<Website, "id" | "name" | "base_url"> | null;
  route: Pick<Route, "id" | "path"> | null;
  targetUrl: string | null;
  statusCode: number | null;
  responseMs: number | null;
  errorMessage: string | null;
  checkedAt: string | null;
};

const PAGE_MARGIN = 36;
const PAGE_WIDTH = 595.28; // A4
const CONTENT_WIDTH = PAGE_WIDTH - PAGE_MARGIN * 2;

export async function renderAlertsPdf(args: {
  rows: AlertExportRow[];
  title?: string;
  subtitle?: string;
  rangeLabel?: string;
  includedTypes: Array<"DOWN" | "RECOVERED">;
}): Promise<Buffer> {
  const { rows, title, subtitle, rangeLabel, includedTypes } = args;

  return await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: PAGE_MARGIN,
      bufferPages: true,
      info: {
        Title: title ?? "Alerts report",
        Author: "Hana Web Monitoring System",
      },
    });

    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const total = rows.length;
    const downCount = rows.filter((r) => r.alert.type === "DOWN").length;
    const upCount = rows.filter((r) => r.alert.type === "RECOVERED").length;
    const emailsSent = rows.filter((r) => r.alert.email_sent).length;
    const uniqueSites = new Set(
      rows.map((r) => r.site?.id).filter(Boolean)
    ).size;

    // 1. Header band
    drawHeader(doc, {
      title: title ?? "Alerts report",
      subtitle: subtitle ?? "Uptime monitoring incidents",
      rangeLabel: rangeLabel ?? null,
      total,
    });

    // 2. Summary stat grid
    doc.y = 130;
    drawSectionTitle(doc, "Summary", null);
    drawStatGrid(doc, [
      { label: "Total", value: String(total), accent: C.prim },
      { label: "Down", value: String(downCount), accent: C.down, sub: "incidents" },
      { label: "Recovered", value: String(upCount), accent: C.up, sub: "restorations" },
      { label: "Emails sent", value: String(emailsSent), accent: C.prim },
      {
        label: "Sites affected",
        value: String(uniqueSites),
        accent: C.prim,
      },
    ]);

    // 3. Info panel
    drawSectionTitle(doc, "Export Info", null);
    drawInfoPanel(doc, [
      ["Generated", format(new Date(), "MMM d, yyyy 'at' HH:mm")],
      ["Time range", rangeLabel ?? "All time"],
      ["Alert types", includedTypes.join(", ")],
      ["Rows", String(total)],
    ]);

    // 4. Incident list
    if (rows.length === 0) {
      drawSectionTitle(doc, "Incidents", null);
      doc
        .fillColor(C.muted)
        .font("Helvetica-Oblique")
        .fontSize(11)
        .text("No alerts match the selected filters.", PAGE_MARGIN, doc.y + 6, {
          width: CONTENT_WIDTH,
        });
    } else {
      drawSectionTitle(doc, "Incidents", rows.length);
      for (const row of rows) {
        drawIncidentCard(doc, row);
      }
    }

    // 5. Footer
    drawFooter(doc);

    doc.end();
  });
}

// ============================================================
// ---- HEADER BAND -------------------------------------------
// ============================================================
function drawHeader(
  doc: PDFKit.PDFDocument,
  opts: {
    title: string;
    subtitle: string;
    rangeLabel: string | null;
    total: number;
  }
) {
  const h = 100;
  doc.save();
  doc.rect(0, 0, PAGE_WIDTH, h).fill(C.hdr);
  doc.rect(0, h, PAGE_WIDTH, 3).fill(C.prim);
  doc.restore();

  const x = PAGE_MARGIN;
  doc.save();
  doc.roundedRect(x, 24, 66, 20, 4).fill(C.prim);
  doc
    .fillColor(C.white)
    .font("Helvetica-Bold")
    .fontSize(10)
    .text("ALERTS", x, 29, { width: 66, align: "center" });
  doc.restore();

  doc
    .fillColor(C.white)
    .font("Helvetica-Bold")
    .fontSize(18)
    .text(opts.title, x + 76, 22);

  doc
    .fillColor(C.mutedLight)
    .font("Helvetica")
    .fontSize(10)
    .text(opts.subtitle, x + 76, 44, { width: CONTENT_WIDTH - 76 });

  // Right-side meta: date + total + range
  const metaY = 58;
  const metaItems: Array<[string, string]> = [
    ["Generated", format(new Date(), "MMM d, yyyy")],
    ["Time", format(new Date(), "HH:mm")],
    ["Total", String(opts.total)],
    ["Range", opts.rangeLabel ?? "All"],
  ];
  const colW = 92;
  const startX = PAGE_WIDTH - PAGE_MARGIN - metaItems.length * colW;
  metaItems.forEach(([k, v], idx) => {
    const cx = startX + idx * colW;
    doc
      .fillColor(C.mutedLight)
      .font("Helvetica")
      .fontSize(8)
      .text(k.toUpperCase(), cx, metaY, {
        width: colW - 8,
        characterSpacing: 0.5,
      });
    doc
      .fillColor(C.white)
      .font("Helvetica-Bold")
      .fontSize(11)
      .text(v, cx, metaY + 12, { width: colW - 8 });
  });
}

// ============================================================
// ---- SECTION TITLE -----------------------------------------
// ============================================================
function drawSectionTitle(
  doc: PDFKit.PDFDocument,
  title: string,
  count: number | null
) {
  ensurePageSpace(doc, 36);
  const y = doc.y + 14;
  doc.rect(PAGE_MARGIN, y, 3, 16).fill(C.prim);
  doc
    .fillColor(C.prim)
    .font("Helvetica-Bold")
    .fontSize(12)
    .text(title, PAGE_MARGIN + 10, y + 1);

  if (count != null) {
    const label = `${count} total`;
    doc.font("Helvetica-Bold").fontSize(9);
    const w = doc.widthOfString(label) + 16;
    const px = PAGE_MARGIN + CONTENT_WIDTH - w;
    doc.save();
    doc.roundedRect(px, y, w, 16, 8).fill(C.primLt);
    doc.restore();
    doc
      .fillColor(C.prim)
      .font("Helvetica-Bold")
      .fontSize(9)
      .text(label, px, y + 4, { width: w, align: "center" });
  }

  doc.y = y + 24;
}

// ============================================================
// ---- STAT GRID ---------------------------------------------
// ============================================================
function drawStatGrid(
  doc: PDFKit.PDFDocument,
  cards: Array<{
    label: string;
    value: string;
    accent: string;
    sub?: string;
  }>
) {
  const gap = 8;
  const cardW = (CONTENT_WIDTH - gap * (cards.length - 1)) / cards.length;
  const cardH = 66;
  const y = doc.y;

  cards.forEach((c, idx) => {
    const x = PAGE_MARGIN + idx * (cardW + gap);
    doc.save();
    doc.roundedRect(x, y, cardW, cardH, 7).fillAndStroke(C.white, C.bdr);
    doc.restore();
    doc.save();
    doc.roundedRect(x + 0.5, y + 0.5, cardW - 1, 3, 2).fill(c.accent);
    doc.restore();
    doc
      .fillColor(c.accent)
      .font("Helvetica-Bold")
      .fontSize(22)
      .text(c.value, x, y + 12, { width: cardW, align: "center" });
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
// ---- INFO PANEL --------------------------------------------
// ============================================================
function drawInfoPanel(
  doc: PDFKit.PDFDocument,
  rows: Array<[string, string]>
) {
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
    doc.save();
    doc.rect(PAGE_MARGIN + 0.5, ry + 0.5, labelW, rowH - 0.5).fill(C.card);
    doc.restore();

    if (idx < rows.length - 1) {
      doc
        .moveTo(PAGE_MARGIN + 6, ry + rowH)
        .lineTo(PAGE_MARGIN + CONTENT_WIDTH - 6, ry + rowH)
        .lineWidth(0.5)
        .strokeColor(C.bdr)
        .stroke();
    }

    doc
      .fillColor(C.muted)
      .font("Helvetica-Bold")
      .fontSize(9)
      .text(r[0], PAGE_MARGIN + 12, ry + 7, { width: labelW - 16 });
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
// ---- INCIDENT CARD -----------------------------------------
// ============================================================
function drawIncidentCard(doc: PDFKit.PDFDocument, row: AlertExportRow) {
  const isDown = row.alert.type === "DOWN";
  const accent = isDown ? C.down : C.up;
  const accentBg = isDown ? C.downBg : C.upBg;
  const accentBdr = isDown ? C.downBdr : C.upBdr;

  const pad = 12;
  const bodyInner = CONTENT_WIDTH - pad * 2;

  const title = row.route
    ? `${row.site?.name ?? "Unknown site"} — ${row.route.path}`
    : row.site?.name ?? "Unknown route";
  const titleH = measureTextHeight(doc, title, {
    font: "Helvetica-Bold",
    size: 11,
    width: bodyInner - 80,
  });
  const headH = Math.max(34, titleH + 16);

  // Build body rows from observed data.
  const fields: Array<[string, string, boolean]> = [];
  fields.push([
    "Time",
    format(new Date(row.alert.created_at), "MMM d, yyyy 'at' HH:mm:ss"),
    false,
  ]);
  if (row.targetUrl) fields.push(["URL", row.targetUrl, true]);
  if (row.statusCode != null) {
    fields.push(["HTTP status", String(row.statusCode), true]);
  }
  if (row.responseMs != null) {
    fields.push(["Response time", `${row.responseMs} ms`, true]);
  }
  if (row.errorMessage) fields.push(["Error", row.errorMessage, true]);
  if (row.alert.message && row.alert.message !== row.errorMessage) {
    fields.push(["Message", row.alert.message, false]);
  }
  fields.push(["Email", row.alert.email_sent ? "sent" : "not sent", false]);

  const labelSize = 7.5;
  const valueSize = 9;
  const gap = 2;
  const rowGap = 5;
  const rowHeights = fields.map(([, v, mono]) => {
    const h = measureTextHeight(doc, v, {
      font: mono ? "Courier" : "Helvetica",
      size: valueSize,
      width: bodyInner,
    });
    return labelSize + gap + h;
  });
  const contentH =
    rowHeights.reduce((a, b) => a + b, 0) +
    (fields.length > 0 ? rowGap * (fields.length - 1) : 0);
  const bodyH = 10 + contentH + 10;
  const totalH = headH + bodyH;

  ensurePageSpace(doc, totalH + 8);
  const y = doc.y;

  // card shell
  doc.save();
  doc
    .roundedRect(PAGE_MARGIN, y, CONTENT_WIDTH, totalH, 7)
    .fillAndStroke(C.white, accentBdr);
  doc.restore();

  // header strip
  doc.save();
  doc
    .roundedRect(PAGE_MARGIN, y, CONTENT_WIDTH, headH, 7)
    .fill(accentBg);
  doc.rect(PAGE_MARGIN, y + headH - 6, CONTENT_WIDTH, 6).fill(accentBg);
  doc.restore();

  // type pill on right
  doc.font("Helvetica-Bold").fontSize(8.5);
  const pillTxt = row.alert.type;
  const pillW = doc.widthOfString(pillTxt) + 16;
  const pillX = PAGE_MARGIN + CONTENT_WIDTH - 10 - pillW;
  const pillY = y + 9;
  doc.save();
  doc.roundedRect(pillX, pillY, pillW, 15, 7.5).fill(accent);
  doc.restore();
  doc
    .fillColor(C.white)
    .font("Helvetica-Bold")
    .fontSize(8.5)
    .text(pillTxt, pillX, pillY + 3.5, {
      width: pillW,
      align: "center",
      characterSpacing: 0.6,
    });

  // title
  doc
    .fillColor(accent)
    .font("Helvetica-Bold")
    .fontSize(11)
    .text(title, PAGE_MARGIN + pad, y + 9, { width: bodyInner - pillW - 8 });

  // body
  const bodyY = y + headH;
  let cy = bodyY + 10;
  fields.forEach(([label, value, mono], idx) => {
    doc
      .fillColor(C.muted)
      .font("Helvetica-Bold")
      .fontSize(labelSize)
      .text(label.toUpperCase(), PAGE_MARGIN + pad, cy, {
        width: bodyInner,
        characterSpacing: 0.7,
      });
    cy += labelSize + gap;
    doc
      .fillColor(C.txt)
      .font(mono ? "Courier" : "Helvetica")
      .fontSize(valueSize)
      .text(value, PAGE_MARGIN + pad, cy, { width: bodyInner });
    cy += rowHeights[idx] - (labelSize + gap);
    if (idx < fields.length - 1) cy += rowGap;
  });

  doc.y = y + totalH + 6;
}

// ============================================================
// ---- FOOTER / PAGE NUMBERS ---------------------------------
// ============================================================
function drawFooter(doc: PDFKit.PDFDocument) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const footerY = doc.page.height - 24;
    doc
      .moveTo(PAGE_MARGIN, footerY - 6)
      .lineTo(PAGE_WIDTH - PAGE_MARGIN, footerY - 6)
      .lineWidth(0.5)
      .strokeColor(C.bdr)
      .stroke();
    doc
      .fillColor(C.muted)
      .font("Helvetica")
      .fontSize(8)
      .text("Hana Web Monitoring System — Alerts Report", PAGE_MARGIN, footerY, {
        width: CONTENT_WIDTH / 2,
      });
    doc
      .fillColor(C.muted)
      .font("Helvetica")
      .fontSize(8)
      .text(
        `Page ${i - range.start + 1} of ${range.count}`,
        PAGE_MARGIN + CONTENT_WIDTH / 2,
        footerY,
        { width: CONTENT_WIDTH / 2, align: "right" }
      );
  }
}

// ============================================================
// ---- HELPERS -----------------------------------------------
// ============================================================
function ensurePageSpace(doc: PDFKit.PDFDocument, need: number) {
  const bottom = doc.page.height - PAGE_MARGIN - 30;
  if (doc.y + need > bottom) doc.addPage();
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

export type { AlertExportRow };
