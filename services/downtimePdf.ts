/**
 * Render a downtime report PDF — one document covering every DOWN route
 * across every affected site, grouped by site, sorted worst-first.
 *
 * Replaces the per-site Slack digest's Block Kit body for users who'd
 * rather get one quiet notification with a PDF attachment than a
 * channel full of separate alerts.
 *
 * Visual language matches services/seoPdf.ts / services/compatPdf.ts —
 * navy header band, severity palette, card-based stat grid, page numbers
 * — so all three downloadable reports look like one product.
 *
 * Contents (in order):
 *   1. Header band — title, window covered, generated time
 *   2. Summary stat grid — sites affected, routes DOWN, longest outage
 *   3. Per-site section (one card per site):
 *        - Site name + URL
 *        - Site-level impact (X/Y routes, %)
 *        - Routes table: path · duration · last error
 *   4. Page numbers in the footer
 *
 * No screenshots, no images — keeps the file small (typically <500 KB)
 * and the render fast (no network fetches needed).
 */
import PDFDocument from "pdfkit";
import { format } from "date-fns";

import {
  formatDurationLabel,
  severityFor,
  type SeverityTier,
} from "@/services/slack";

// ── Visual tokens — kept in sync with the other PDF renderers. ─────────
const C = {
  hdr: "#0f172a",
  txt: "#1e293b",
  muted: "#64748b",
  mutedLight: "#94a3b8",
  bdr: "#e2e8f0",
  card: "#f8fafc",
  bg: "#f1f5f9",
  white: "#ffffff",

  prim: "#1e40af",
  primLt: "#dbeafe",

  // Severity colours mapped from the Slack severityFor() tiers.
  warn: "#d97706",
  warnBg: "#fffbeb",
  warnBdr: "#fed7aa",
  fail: "#dc2626",
  failBg: "#fef2f2",
  failBdr: "#fecaca",
  severe: "#7c2d12",
  severeBg: "#fef2f2",
  severeBdr: "#fca5a5",
};

const PAGE_MARGIN = 40;
const PAGE_WIDTH = 595.28; // A4
const CONTENT_WIDTH = PAGE_WIDTH - PAGE_MARGIN * 2;

export interface DowntimeRouteEntry {
  routePath: string;
  fullUrl: string;
  /** When the DOWN alert was first raised. */
  downSinceIso: string;
  downForMinutes: number;
  /** Last error message captured by the monitor, if any. */
  lastError: string | null;
}

export interface DowntimeSiteEntry {
  websiteId: string;
  websiteName: string;
  websiteUrl: string;
  /** Currently active routes on this site (for impact %). */
  routesActive: number;
  /** Currently DOWN routes (live count, not just the ones in this report). */
  routesDown: number;
  /** The DOWN routes covered by this report, sorted worst-first by caller. */
  routes: DowntimeRouteEntry[];
}

export interface DowntimeReportInput {
  /** Inclusive period start; e.g. "30 minutes ago" for a 30-min digest. */
  windowStartIso: string;
  /** Inclusive period end; usually `now` at generation time. */
  windowEndIso: string;
  /** Pre-grouped, pre-sorted (worst-first) per-site entries. */
  sites: DowntimeSiteEntry[];
}

// ── PDF helpers (mostly mirroring the seo / compat renderers) ─────────
function severityColors(tier: SeverityTier) {
  if (tier === "severe") {
    return { fg: C.severe, bg: C.severeBg, bdr: C.severeBdr };
  }
  if (tier === "critical") {
    return { fg: C.fail, bg: C.failBg, bdr: C.failBdr };
  }
  return { fg: C.warn, bg: C.warnBg, bdr: C.warnBdr };
}

function severityLabel(tier: SeverityTier) {
  return tier === "severe" ? "EXTENDED" : tier === "critical" ? "CRITICAL" : "WARNING";
}

function drawHeaderBand(doc: PDFKit.PDFDocument, input: DowntimeReportInput) {
  const headerHeight = 90;
  doc.save();
  doc.rect(0, 0, PAGE_WIDTH, headerHeight).fill(C.hdr);

  doc
    .fillColor(C.white)
    .font("Helvetica-Bold")
    .fontSize(20)
    .text("Downtime Report", PAGE_MARGIN, 24);

  const windowStart = format(
    new Date(input.windowStartIso),
    "MMM d, HH:mm 'UTC'"
  );
  const windowEnd = format(
    new Date(input.windowEndIso),
    "MMM d, HH:mm 'UTC'"
  );
  doc
    .fillColor("#cbd5e1")
    .font("Helvetica")
    .fontSize(10)
    .text(
      `Period: ${windowStart} → ${windowEnd}   ·   Generated ${format(new Date(), "MMM d, yyyy HH:mm 'UTC'")}`,
      PAGE_MARGIN,
      52
    );

  doc.restore();
  doc.y = headerHeight + 16;
}

function drawSummaryStats(
  doc: PDFKit.PDFDocument,
  input: DowntimeReportInput
) {
  const totalRoutes = input.sites.reduce((a, s) => a + s.routes.length, 0);
  const longest = input.sites
    .flatMap((s) => s.routes)
    .reduce((a, r) => Math.max(a, r.downForMinutes), 0);
  const sitesAffected = input.sites.length;

  const cellW = (CONTENT_WIDTH - 16) / 3;
  const top = doc.y;

  const cards: Array<{ label: string; value: string; fg: string }> = [
    {
      label: "Sites affected",
      value: String(sitesAffected),
      fg: sitesAffected > 0 ? C.fail : C.muted,
    },
    {
      label: "Routes DOWN",
      value: String(totalRoutes),
      fg: totalRoutes > 0 ? C.fail : C.muted,
    },
    {
      label: "Longest outage",
      value: longest > 0 ? formatDurationLabel(longest) : "—",
      fg: longest > 0 ? severityColors(severityFor(longest)).fg : C.muted,
    },
  ];

  cards.forEach((card, i) => {
    const x = PAGE_MARGIN + i * (cellW + 8);
    doc
      .roundedRect(x, top, cellW, 64, 6)
      .fillAndStroke(C.card, C.bdr);

    doc
      .fillColor(C.muted)
      .font("Helvetica")
      .fontSize(9)
      .text(card.label.toUpperCase(), x + 12, top + 10, {
        characterSpacing: 0.5,
      });

    doc
      .fillColor(card.fg)
      .font("Helvetica-Bold")
      .fontSize(22)
      .text(card.value, x + 12, top + 26, { width: cellW - 24 });
  });

  doc.y = top + 64 + 18;
}

function ensureSpace(doc: PDFKit.PDFDocument, needed: number) {
  if (doc.y + needed > doc.page.height - PAGE_MARGIN) {
    doc.addPage();
  }
}

function drawSiteSection(
  doc: PDFKit.PDFDocument,
  site: DowntimeSiteEntry
) {
  const longestMin = site.routes.reduce(
    (a, r) => Math.max(a, r.downForMinutes),
    0
  );
  const tier = severityFor(longestMin);
  const colors = severityColors(tier);

  ensureSpace(doc, 100);

  // ── Card header ─────────────────────────────────────────────────────
  const startY = doc.y;
  const titleX = PAGE_MARGIN + 12;

  // Severity pill
  const pillW = 90;
  const pillH = 18;
  doc.save();
  doc
    .roundedRect(PAGE_MARGIN, startY, CONTENT_WIDTH, 56, 6)
    .fillAndStroke(colors.bg, colors.bdr);

  doc
    .roundedRect(PAGE_MARGIN + CONTENT_WIDTH - pillW - 12, startY + 12, pillW, pillH, 4)
    .fill(colors.fg);
  doc
    .fillColor(C.white)
    .font("Helvetica-Bold")
    .fontSize(9)
    .text(
      severityLabel(tier),
      PAGE_MARGIN + CONTENT_WIDTH - pillW - 12,
      startY + 16,
      { width: pillW, align: "center", characterSpacing: 0.5 }
    );

  doc.restore();

  // Title + URL inside card
  doc
    .fillColor(C.txt)
    .font("Helvetica-Bold")
    .fontSize(13)
    .text(site.websiteName, titleX, startY + 10, {
      width: CONTENT_WIDTH - pillW - 30,
    });
  doc
    .fillColor(C.muted)
    .font("Helvetica")
    .fontSize(9)
    .text(site.websiteUrl, titleX, startY + 28, {
      width: CONTENT_WIDTH - pillW - 30,
    });

  // Impact line
  const impactPct = site.routesActive
    ? Math.round((site.routesDown / site.routesActive) * 100)
    : 0;
  const impactStr = `${site.routesDown} of ${site.routesActive} active routes DOWN${
    site.routesActive ? ` (${impactPct}%)` : ""
  }   ·   longest down ${formatDurationLabel(longestMin)}`;
  doc
    .fillColor(C.txt)
    .font("Helvetica")
    .fontSize(9.5)
    .text(impactStr, titleX, startY + 42);

  doc.y = startY + 56 + 8;

  // ── Routes table ────────────────────────────────────────────────────
  drawRoutesTable(doc, site.routes);
  doc.y += 14;
}

function drawRoutesTable(
  doc: PDFKit.PDFDocument,
  routes: DowntimeRouteEntry[]
) {
  const colPath = PAGE_MARGIN;
  const colDur = PAGE_MARGIN + CONTENT_WIDTH * 0.55;
  const colErr = PAGE_MARGIN + CONTENT_WIDTH * 0.7;
  const widthPath = colDur - colPath - 6;
  const widthErr = PAGE_MARGIN + CONTENT_WIDTH - colErr;

  // Header row
  ensureSpace(doc, 24);
  const headerY = doc.y;
  doc
    .rect(PAGE_MARGIN, headerY, CONTENT_WIDTH, 18)
    .fill(C.bg);
  doc
    .fillColor(C.muted)
    .font("Helvetica-Bold")
    .fontSize(8)
    .text("ROUTE", colPath + 6, headerY + 5, { width: widthPath, characterSpacing: 0.5 })
    .text("DOWN FOR", colDur, headerY + 5, { characterSpacing: 0.5 })
    .text("LAST ERROR", colErr, headerY + 5, { characterSpacing: 0.5 });
  doc.y = headerY + 18;

  for (const r of routes) {
    const dur = formatDurationLabel(r.downForMinutes);
    const err = (r.lastError ?? "").slice(0, 80);
    const tier = severityFor(r.downForMinutes);
    const colors = severityColors(tier);

    // Measure required height for the path column (paths can wrap).
    const pathHeight = doc
      .font("Courier")
      .fontSize(8.5)
      .heightOfString(r.routePath, { width: widthPath });
    const errHeight = doc
      .font("Helvetica")
      .fontSize(8.5)
      .heightOfString(err || "—", { width: widthErr });
    const rowHeight = Math.max(18, Math.max(pathHeight, errHeight) + 8);

    ensureSpace(doc, rowHeight);
    const rowY = doc.y;

    doc
      .moveTo(PAGE_MARGIN, rowY)
      .lineTo(PAGE_MARGIN + CONTENT_WIDTH, rowY)
      .strokeColor(C.bdr)
      .lineWidth(0.5)
      .stroke();

    doc
      .fillColor(C.txt)
      .font("Courier")
      .fontSize(8.5)
      .text(r.routePath, colPath + 6, rowY + 5, { width: widthPath });

    doc
      .fillColor(colors.fg)
      .font("Helvetica-Bold")
      .fontSize(8.5)
      .text(dur, colDur, rowY + 5);

    doc
      .fillColor(C.muted)
      .font("Helvetica")
      .fontSize(8.5)
      .text(err || "—", colErr, rowY + 5, { width: widthErr });

    doc.y = rowY + rowHeight;
  }

  // Bottom border for the table
  doc
    .moveTo(PAGE_MARGIN, doc.y)
    .lineTo(PAGE_MARGIN + CONTENT_WIDTH, doc.y)
    .strokeColor(C.bdr)
    .lineWidth(0.5)
    .stroke();
}

function drawPageNumbers(doc: PDFKit.PDFDocument) {
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    const footerY = doc.page.height - 28;
    doc
      .fillColor(C.mutedLight)
      .font("Helvetica")
      .fontSize(8)
      .text(
        `Hana Web Monitor · Downtime Report · Page ${i + 1} of ${range.count}`,
        PAGE_MARGIN,
        footerY,
        { width: CONTENT_WIDTH, align: "center" }
      );
  }
}

/**
 * Build the PDF and resolve to a Buffer ready to upload to Storage or
 * email as an attachment. Idempotent — caller controls when to render.
 */
export async function renderDowntimePdf(
  input: DowntimeReportInput
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: "A4",
        margin: PAGE_MARGIN,
        bufferPages: true,
        info: {
          Title: "Hana Web Monitor — Downtime Report",
          Author: "Hana Web Monitor",
          CreationDate: new Date(),
        },
      });

      const chunks: Buffer[] = [];
      doc.on("data", (c) => chunks.push(c as Buffer));
      doc.on("end", () => resolve(Buffer.concat(chunks)));
      doc.on("error", reject);

      drawHeaderBand(doc, input);
      drawSummaryStats(doc, input);

      if (input.sites.length === 0) {
        doc
          .fillColor(C.muted)
          .font("Helvetica")
          .fontSize(11)
          .text(
            "No DOWN routes in this period. ✅",
            PAGE_MARGIN,
            doc.y + 8,
            { width: CONTENT_WIDTH, align: "center" }
          );
      } else {
        for (const site of input.sites) {
          drawSiteSection(doc, site);
        }
      }

      drawPageNumbers(doc);
      doc.end();
    } catch (e) {
      reject(e);
    }
  });
}
