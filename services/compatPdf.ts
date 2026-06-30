/**
 * Generate a downloadable PDF report for a single compatibility build.
 * Visual language mirrors `services/seoPdf.ts` and `services/alertsPdf.ts`
 * — same navy header band, severity palette, card-based stat grid, page
 * numbers in the footer — so the three exports look like one product.
 *
 * Contents (in order):
 *   1. Header band — title, website + URL, build status, generated time
 *   2. Summary stat grid — JS errors / network failures / avg load time
 *   3. Compatibility issues table — same fields as the on-screen panel
 *      (severity, browser, what-found, where, how-to-fix, why)
 *   4. One card per browser with the embedded screenshot + per-browser
 *      telemetry chips
 *
 * Screenshots are downloaded server-side from Supabase Storage, downscaled
 * with `sharp` to ~900px wide JPEG, and embedded with `doc.image(buffer)`.
 * Without the downscale, full-page mobile screenshots can push the PDF
 * past 30 MB; downscaled they're typically <1 MB total.
 */
import PDFDocument from "pdfkit";
import sharp from "sharp";
import { format } from "date-fns";
import type {
  CompatBuild,
  CompatBuildStatus,
  CompatScreenshot,
  Website,
} from "@/types/database";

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

  fail: "#dc2626",
  failBg: "#fef2f2",
  failBdr: "#fecaca",
  warn: "#d97706",
  warnBg: "#fffbeb",
  warnBdr: "#fed7aa",
  pass: "#16a34a",
  passBg: "#dcfce7",
  passBdr: "#bbf7d0",
};

const PAGE_MARGIN = 40;
const PAGE_WIDTH = 595.28; // A4
const CONTENT_WIDTH = PAGE_WIDTH - PAGE_MARGIN * 2;
const SCREENSHOT_BUCKET = "compat-screenshots";
const SCREENSHOT_TARGET_WIDTH = 900;

type CompatIssueSeverity = "fail" | "warn";

type CompatIssue = {
  id: string;
  severity: CompatIssueSeverity;
  category: "JavaScript" | "Network" | "Performance" | "Browser launch";
  browser: string;
  title: string;
  whatFound: string | null;
  whereLocation: string;
  whyItMatters: string;
  howToFix: string;
};

// Same thresholds + extraction logic as components/SeoCompatPanel.tsx so the
// PDF and the in-app panel agree on what counts as an issue.
const JS_FAIL_THRESHOLD = 5;
const NET_FAIL_THRESHOLD = 10;
const LOAD_WARN_MS = 5_000;
const LOAD_FAIL_MS = 8_000;

function extractCompatIssues(build: CompatBuild): CompatIssue[] {
  const issues: CompatIssue[] = [];
  for (const shot of build.screenshots) {
    const where = `${shot.name} (${shot.engine}${shot.device ? `, ${shot.device}` : `, ${shot.viewport}`})`;
    const sIdx = `${shot.engine}|${shot.viewport}|${shot.device ?? ""}`;

    if (!shot.storage_path && shot.error) {
      issues.push({
        id: `launch:${sIdx}`,
        severity: "fail",
        category: "Browser launch",
        browser: shot.name,
        title: `${shot.name} couldn't load the site`,
        whatFound: shot.error,
        whereLocation: where,
        whyItMatters:
          "Users on this browser/device can't reach the site at all. Whatever causes the failure (TLS, navigation timeout, JS bootstrap error, redirect loop, etc.) is a launch-blocking bug.",
        howToFix:
          "Open the site in this exact browser locally to reproduce. The most common culprits are: an HTTPS / HSTS misconfiguration only this engine enforces, a service worker stuck in a bad state, a navigation redirect loop, or a cold-start API call that never resolves. The audit's recorded error message points at the failing layer.",
      });
      continue;
    }
    const jsErr = shot.console_errors ?? 0;
    if (jsErr > 0) {
      issues.push({
        id: `js:${sIdx}`,
        severity: jsErr > JS_FAIL_THRESHOLD ? "fail" : "warn",
        category: "JavaScript",
        browser: shot.name,
        title: `${jsErr} JavaScript error${jsErr === 1 ? "" : "s"} on ${shot.name}`,
        whatFound: (shot.console_error_samples ?? []).slice(0, 5).join("\n") || null,
        whereLocation: where,
        whyItMatters:
          "Console errors usually mean a feature on the page is broken (form validation, cart, search, modal, third-party widget). Real users see the page render but interactions silently fail — the most common cause of low conversion that's hard to spot in QA.",
        howToFix:
          "Open the site in this browser, open DevTools → Console, and reproduce. Common patterns: 'Cannot read properties of undefined' = missing optional chain or API field; 'XYZ is not defined' = script failed to load or runs out of order; 'Mixed Content' = http:// resource on https:// page; engine-specific = WebKit lacks some Chrome-only DOM APIs (check caniuse.com).",
      });
    }
    const netFail = shot.network_failures ?? 0;
    if (netFail > 0) {
      issues.push({
        id: `net:${sIdx}`,
        severity: netFail > NET_FAIL_THRESHOLD ? "fail" : "warn",
        category: "Network",
        browser: shot.name,
        title: `${netFail} network request${netFail === 1 ? "" : "s"} failed on ${shot.name}`,
        whatFound: (shot.network_failure_samples ?? []).slice(0, 5).join("\n") || null,
        whereLocation: where,
        whyItMatters:
          "Failed network calls mean missing images, broken third-party widgets (maps, analytics, fonts, payment), or unsuccessful API responses. Users see incomplete pages and non-functional features. Repeated 4xx on payment SDKs leaks orders.",
        howToFix:
          "Inspect each failing URL: 404 → asset moved/missing (fix the link or upload); 5xx → server-side error (check API/CDN logs); cancelled/no status → CORS, mixed-content, or cert error specific to that browser. Failures on every browser usually mean a third-party outage; ones unique to one engine usually indicate a compatibility issue.",
      });
    }
    const loadMs = shot.load_time_ms ?? 0;
    if (loadMs > LOAD_WARN_MS) {
      issues.push({
        id: `perf:${sIdx}`,
        severity: loadMs > LOAD_FAIL_MS ? "fail" : "warn",
        category: "Performance",
        browser: shot.name,
        title: `${shot.name} loaded in ${(loadMs / 1000).toFixed(1)}s`,
        whatFound: `loadEventEnd − navigationStart = ${loadMs}ms`,
        whereLocation: where,
        whyItMatters:
          "Pages that take longer than 3 seconds to load lose roughly 50% of mobile users (per Google). Above 5 seconds is universally considered broken.",
        howToFix:
          "Run the live site through Lighthouse / PageSpeed Insights for actionable specifics. Biggest wins for florist sites: serve images via Cloudinary with auto-format conversion (.webp / .avif) and responsive resizing; defer non-critical JS until first user interaction; eliminate render-blocking CSS; enable Brotli/gzip on text assets.",
      });
    }
  }
  return issues;
}

/**
 * Download a screenshot from Storage and downscale to a JPEG suitable for
 * embedding. Returns null on failure (network glitch, missing object) so
 * the PDF can render a placeholder instead of crashing.
 */
async function fetchAndCompressScreenshot(
  storagePath: string
): Promise<Buffer | null> {
  // Backend-aware download via lib/storage — STORAGE_BACKEND picks
  // Supabase or filesystem.
  try {
    const { downloadFile } = await import("@/lib/storage");
    const buf = await downloadFile(SCREENSHOT_BUCKET, storagePath);
    if (!buf) return null;
    const out = await sharp(buf)
      .resize({
        width: SCREENSHOT_TARGET_WIDTH,
        withoutEnlargement: true,
      })
      .jpeg({ quality: 75, mozjpeg: true })
      .toBuffer();
    return out;
  } catch {
    return null;
  }
}

export async function renderCompatPdf(args: {
  website: Website;
  build: CompatBuild;
}): Promise<Buffer> {
  const { website, build } = args;

  // Pre-fetch all screenshot bytes in parallel (downscaled).
  const imageBufs = await Promise.all(
    build.screenshots.map(async (s) =>
      s.storage_path ? fetchAndCompressScreenshot(s.storage_path) : null
    )
  );

  return await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: PAGE_MARGIN,
      bufferPages: true,
      info: {
        Title: `Compatibility report — ${website.name}`,
        Author: "Hana Web Monitoring System",
      },
    });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    drawHeader(doc, website, build);
    doc.y = 130;

    // ─── Summary ─────────────────────────────────────────────────────
    drawSectionTitle(doc, "Summary", null);
    drawSummaryGrid(doc, build);

    // ─── Issues ──────────────────────────────────────────────────────
    const issues = extractCompatIssues(build);
    drawSectionTitle(doc, "Compatibility Issues", issues.length);
    if (issues.length === 0) {
      doc
        .fillColor(C.muted)
        .font("Helvetica-Oblique")
        .fontSize(10)
        .text(
          "No JS errors, network failures, or slow loads detected across the captured browsers.",
          PAGE_MARGIN,
          doc.y + 4,
          { width: CONTENT_WIDTH }
        );
      doc.y += 24;
    } else {
      for (const iss of issues) {
        drawIssueCard(doc, iss);
      }
    }

    // ─── Per-browser screenshots ────────────────────────────────────
    drawSectionTitle(doc, "Per-browser screenshots", build.screenshots.length);
    build.screenshots.forEach((shot, i) => {
      drawScreenshotCard(doc, shot, imageBufs[i]);
    });

    drawFooter(doc);
    doc.end();
  });
}

// ─── Layout primitives ─────────────────────────────────────────────────

function drawHeader(doc: PDFKit.PDFDocument, website: Website, build: CompatBuild) {
  const h = 100;
  doc.save();
  doc.rect(0, 0, PAGE_WIDTH, h).fill(C.hdr);
  doc.rect(0, h, PAGE_WIDTH, 3).fill(C.prim);
  doc.restore();

  const titleX = PAGE_MARGIN;

  doc.save();
  doc.roundedRect(titleX, 24, 80, 20, 4).fill(C.prim);
  doc
    .fillColor(C.white)
    .font("Helvetica-Bold")
    .fontSize(10)
    .text("COMPAT", titleX, 30, { width: 80, align: "center" });
  doc.restore();

  doc
    .fillColor(C.white)
    .font("Helvetica-Bold")
    .fontSize(18)
    .text("Compatibility Report", titleX + 90, 22);

  doc
    .fillColor(C.mutedLight)
    .font("Helvetica")
    .fontSize(10)
    .text(`${website.name}  ·  ${website.base_url}`, titleX + 90, 44, {
      width: CONTENT_WIDTH - 90,
    });

  // Right-side meta columns
  const metaY = 58;
  const metaItems: Array<[string, string]> = [
    ["STATUS", build.status.toUpperCase()],
    [
      "GENERATED",
      format(new Date(), "MMM d, yyyy · HH:mm"),
    ],
    ["BROWSERS", `${build.screenshots.filter((s) => s.storage_path).length} / ${build.browsers.length}`],
  ];
  const colWidth = 110;
  const startX = PAGE_WIDTH - PAGE_MARGIN - metaItems.length * colWidth;
  metaItems.forEach(([k, v], idx) => {
    const x = startX + idx * colWidth;
    doc
      .fillColor(C.mutedLight)
      .font("Helvetica")
      .fontSize(8)
      .text(k, x, metaY, { width: colWidth - 8, characterSpacing: 0.5 });
    doc
      .fillColor(C.white)
      .font("Helvetica-Bold")
      .fontSize(11)
      .text(v, x, metaY + 12, { width: colWidth - 8 });
  });
}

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
    const label = `${count}`;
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

function drawSummaryGrid(doc: PDFKit.PDFDocument, build: CompatBuild) {
  const totalJsErrors = build.screenshots.reduce(
    (a, s) => a + (s.console_errors ?? 0),
    0
  );
  const totalNetFails = build.screenshots.reduce(
    (a, s) => a + (s.network_failures ?? 0),
    0
  );
  const loadTimes = build.screenshots
    .map((s) => s.load_time_ms)
    .filter((v): v is number => v != null && v > 0);
  const avgLoadMs =
    loadTimes.length === 0
      ? null
      : Math.round(loadTimes.reduce((a, b) => a + b, 0) / loadTimes.length);

  const cards: Array<{
    label: string;
    value: string;
    accent: string;
    sub?: string;
  }> = [
    {
      label: "JS Errors",
      value: String(totalJsErrors),
      accent: totalJsErrors > 0 ? C.fail : C.pass,
      sub: totalJsErrors > 0 ? "across browsers" : "no console errors",
    },
    {
      label: "Network Failures",
      value: String(totalNetFails),
      accent: totalNetFails > 0 ? C.warn : C.pass,
      sub: totalNetFails > 0 ? "4xx/5xx + failed" : "all assets loaded",
    },
    {
      label: "Avg Load Time",
      value: avgLoadMs == null ? "—" : `${(avgLoadMs / 1000).toFixed(2)}s`,
      accent:
        avgLoadMs == null
          ? C.muted
          : avgLoadMs > LOAD_FAIL_MS
            ? C.fail
            : avgLoadMs > LOAD_WARN_MS
              ? C.warn
              : C.pass,
      sub:
        loadTimes.length > 0
          ? `slowest ${(Math.max(...loadTimes) / 1000).toFixed(2)}s`
          : "no readings",
    },
  ];

  const gap = 10;
  const cardW = (CONTENT_WIDTH - gap * (cards.length - 1)) / cards.length;
  const cardH = 70;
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
      .fillColor(C.muted)
      .font("Helvetica-Bold")
      .fontSize(8)
      .text(c.label.toUpperCase(), x + 12, y + 12, { characterSpacing: 0.6 });
    doc
      .fillColor(c.accent)
      .font("Helvetica-Bold")
      .fontSize(22)
      .text(c.value, x + 12, y + 24);
    if (c.sub) {
      doc
        .fillColor(C.mutedLight)
        .font("Helvetica")
        .fontSize(8)
        .text(c.sub, x + 12, y + 52, { width: cardW - 24 });
    }
  });
  doc.y = y + cardH;
}

function drawIssueCard(doc: PDFKit.PDFDocument, issue: CompatIssue) {
  const isFailure = issue.severity === "fail";
  const accent = isFailure ? C.fail : C.warn;
  const accentBg = isFailure ? C.failBg : C.warnBg;
  const accentBdr = isFailure ? C.failBdr : C.warnBdr;

  // Estimate body height based on text content.
  const pad = 12;
  const bodyInner = CONTENT_WIDTH - pad * 2;
  const fields: Array<[string, string, boolean]> = [];
  if (issue.whatFound) fields.push(["What we found", issue.whatFound, true]);
  fields.push(["Where", issue.whereLocation, true]);
  fields.push(["How to fix", issue.howToFix, false]);
  fields.push(["Why this matters", issue.whyItMatters, false]);

  const labelSize = 7.5;
  const valueSize = 9;
  const gap = 3;
  const rowGap = 5;
  const rowHeights = fields.map(([, v, mono]) => {
    const h = measureTextHeight(doc, v, {
      font: mono ? "Courier" : "Helvetica",
      size: valueSize,
      width: bodyInner,
    });
    return labelSize + gap + h;
  });
  const headH = 30;
  const bodyH =
    10 +
    rowHeights.reduce((a, b) => a + b, 0) +
    (fields.length > 0 ? rowGap * (fields.length - 1) : 0) +
    10;
  const totalH = headH + bodyH;

  ensurePageSpace(doc, totalH + 8);
  const y = doc.y;

  doc.save();
  doc.roundedRect(PAGE_MARGIN, y, CONTENT_WIDTH, totalH, 7).fillAndStroke(C.white, accentBdr);
  doc.restore();

  doc.save();
  doc.roundedRect(PAGE_MARGIN, y, CONTENT_WIDTH, headH, 7).fill(accentBg);
  doc.rect(PAGE_MARGIN, y + headH - 6, CONTENT_WIDTH, 6).fill(accentBg);
  doc.restore();

  // Severity pill
  doc.font("Helvetica-Bold").fontSize(8.5);
  const pillTxt = isFailure ? "FAIL" : "WARN";
  const pillW = doc.widthOfString(pillTxt) + 14;
  const pillX = PAGE_MARGIN + CONTENT_WIDTH - 12 - pillW;
  const pillY = y + 8;
  doc.save();
  doc.roundedRect(pillX, pillY, pillW, 14, 7).fill(accent);
  doc.restore();
  doc
    .fillColor(C.white)
    .font("Helvetica-Bold")
    .fontSize(8.5)
    .text(pillTxt, pillX, pillY + 3.5, { width: pillW, align: "center" });

  // Title
  doc
    .fillColor(accent)
    .font("Helvetica-Bold")
    .fontSize(11)
    .text(issue.title, PAGE_MARGIN + pad, y + 8, { width: bodyInner - pillW - 8 });

  // Body fields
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

function drawScreenshotCard(
  doc: PDFKit.PDFDocument,
  shot: CompatScreenshot,
  imageBuf: Buffer | null
) {
  const captured = Boolean(shot.storage_path && imageBuf);
  const pad = 12;

  // Header section: name + engine + telemetry chips
  const headH = 56;
  // Body — embedded image with proportional height (max width = CONTENT_WIDTH - pad*2)
  const maxImgWidth = CONTENT_WIDTH - pad * 2;
  let imgWidth = 0;
  let imgHeight = 0;
  if (captured && imageBuf) {
    try {
      // We compressed to ~SCREENSHOT_TARGET_WIDTH; pdfkit reads the dims
      // from the embedded JPEG header automatically. Use `image()` with
      // `fit: [w, h]` so very tall captures get clamped.
      const maxImgHeight = 600;
      imgWidth = maxImgWidth;
      imgHeight = maxImgHeight;
    } catch {
      imgWidth = 0;
      imgHeight = 0;
    }
  }
  const noImageHeight = 60;
  const bodyH = captured && imageBuf ? imgHeight + 24 : noImageHeight;
  const totalH = headH + bodyH;

  ensurePageSpace(doc, totalH + 12);
  const y = doc.y;

  // Card shell
  doc.save();
  doc.roundedRect(PAGE_MARGIN, y, CONTENT_WIDTH, totalH, 7).fillAndStroke(C.white, C.bdr);
  doc.restore();

  // Header strip background
  doc.save();
  doc.rect(PAGE_MARGIN + 0.5, y + 0.5, CONTENT_WIDTH - 1, headH).fill(C.card);
  doc.restore();

  // Status chip top-right
  const chipColor = captured ? C.pass : C.fail;
  const chipBg = captured ? C.passBg : C.failBg;
  const chipBdr = captured ? C.passBdr : C.failBdr;
  const chipTxt = captured ? "CAPTURED" : "FAILED";
  doc.font("Helvetica-Bold").fontSize(8);
  const chipW = doc.widthOfString(chipTxt) + 14;
  const chipX = PAGE_MARGIN + CONTENT_WIDTH - 12 - chipW;
  const chipY = y + 12;
  doc.save();
  doc
    .roundedRect(chipX, chipY, chipW, 14, 7)
    .fillAndStroke(chipBg, chipBdr);
  doc.restore();
  doc
    .fillColor(chipColor)
    .font("Helvetica-Bold")
    .fontSize(8)
    .text(chipTxt, chipX, chipY + 3.5, { width: chipW, align: "center" });

  // Title + meta
  doc
    .fillColor(C.txt)
    .font("Helvetica-Bold")
    .fontSize(11)
    .text(shot.name, PAGE_MARGIN + pad, y + 10, { width: maxImgWidth - chipW - 8 });
  doc
    .fillColor(C.muted)
    .font("Helvetica")
    .fontSize(9)
    .text(
      `${shot.engine} · ${shot.device ?? shot.viewport}`,
      PAGE_MARGIN + pad,
      y + 24
    );

  // Telemetry chips row
  const chipsY = y + 38;
  let cx = PAGE_MARGIN + pad;
  const chips: Array<{ text: string; color: string; bg: string }> = [];
  if (shot.load_time_ms != null && shot.load_time_ms > 0) {
    const sec = (shot.load_time_ms / 1000).toFixed(2);
    const slow =
      shot.load_time_ms > LOAD_FAIL_MS
        ? "fail"
        : shot.load_time_ms > LOAD_WARN_MS
          ? "warn"
          : "ok";
    chips.push({
      text: `${sec}s load`,
      color: slow === "fail" ? C.fail : slow === "warn" ? C.warn : C.muted,
      bg: slow === "fail" ? C.failBg : slow === "warn" ? C.warnBg : C.bg,
    });
  }
  if ((shot.console_errors ?? 0) > 0) {
    chips.push({
      text: `${shot.console_errors} JS error${shot.console_errors === 1 ? "" : "s"}`,
      color: C.fail,
      bg: C.failBg,
    });
  }
  if ((shot.network_failures ?? 0) > 0) {
    chips.push({
      text: `${shot.network_failures} net failure${shot.network_failures === 1 ? "" : "s"}`,
      color: C.warn,
      bg: C.warnBg,
    });
  }
  doc.font("Helvetica").fontSize(8);
  for (const ch of chips) {
    const w = doc.widthOfString(ch.text) + 10;
    doc.save();
    doc.roundedRect(cx, chipsY, w, 12, 6).fill(ch.bg);
    doc.restore();
    doc.fillColor(ch.color).text(ch.text, cx, chipsY + 2.5, { width: w, align: "center" });
    cx += w + 4;
  }

  // Image or placeholder
  if (captured && imageBuf) {
    try {
      doc.image(imageBuf, PAGE_MARGIN + pad, y + headH + 6, {
        fit: [maxImgWidth, imgHeight - 12],
        align: "center",
      });
    } catch {
      // pdfkit can occasionally choke on a JPEG it doesn't like — render
      // the placeholder line in that case.
      doc
        .fillColor(C.muted)
        .font("Helvetica-Oblique")
        .fontSize(10)
        .text(
          "(image could not be embedded)",
          PAGE_MARGIN + pad,
          y + headH + 12,
          { width: maxImgWidth }
        );
    }
  } else {
    doc
      .fillColor(C.muted)
      .font("Helvetica-Oblique")
      .fontSize(10)
      .text(
        shot.error ?? "(no screenshot captured)",
        PAGE_MARGIN + pad,
        y + headH + 14,
        { width: maxImgWidth }
      );
  }

  doc.y = y + totalH + 8;
}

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
      .text(
        "Hana Web Monitoring System — Compatibility Report",
        PAGE_MARGIN,
        footerY,
        { width: CONTENT_WIDTH / 2 }
      );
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

// Suppress unused-import warnings — pdfkit's types complain otherwise
void (null as unknown as CompatBuildStatus);
