/**
 * GET /api/websites/bulk-template
 *
 * Streams a styled .xlsx template the bulk-import flow knows how to
 * parse. Two columns ("Live URL", "Staging URL") plus a row of
 * example data so the user sees the expected shape at a glance.
 *
 * Kept separate from the import endpoint so the "Download template"
 * button can just be a plain anchor — no client-side XLSX generation.
 */
import ExcelJS from "exceljs";
import { requireApiAuth } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const unauth = await requireApiAuth();
  if (unauth) return unauth;

  const wb = new ExcelJS.Workbook();
  wb.creator = "Hana Web Monitoring System";
  wb.created = new Date();
  wb.title = "Bulk website import template";

  const ws = wb.addWorksheet("Websites", {
    views: [{ state: "frozen", ySplit: 1 }],
  });

  ws.columns = [
    { header: "Live URL", key: "live", width: 50 },
    { header: "Staging URL", key: "staging", width: 50 },
  ];

  // Header styling
  const hdr = ws.getRow(1);
  hdr.height = 22;
  hdr.font = { bold: true, color: { argb: "FFFFFFFF" } };
  hdr.eachCell((cell) => {
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF1E3A8A" },
    };
    cell.alignment = { vertical: "middle", horizontal: "left" };
    cell.border = {
      bottom: { style: "medium", color: { argb: "FF1E3A8A" } },
    };
  });

  // A couple of example rows so the user sees the shape.
  ws.addRow({
    live: "https://www.example.com",
    staging: "https://staging.example.com",
  });
  ws.addRow({
    live: "https://www.acme.co.uk",
    staging: "",
  });

  for (let r = 2; r <= 3; r++) {
    const row = ws.getRow(r);
    row.font = { italic: true, color: { argb: "FF64748B" } };
    row.eachCell({ includeEmpty: true }, (cell) => {
      cell.alignment = { vertical: "middle", horizontal: "left" };
    });
  }

  // Help note in row 5 (out of the way but visible)
  ws.mergeCells("A5:B5");
  const note = ws.getCell("A5");
  note.value =
    "Tip: Live URL is required. Staging URL is optional (leave blank if there's no staging environment). The website name is auto-derived from the live URL's hostname — edit it from the dashboard afterwards.";
  note.font = { italic: true, color: { argb: "FF334155" }, size: 10 };
  note.alignment = { wrapText: true, vertical: "top" };
  ws.getRow(5).height = 48;

  const arr = await wb.xlsx.writeBuffer();
  const buf = Buffer.from(arr as ArrayBuffer);

  return new Response(buf as BodyInit, {
    status: 200,
    headers: {
      "content-type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition":
        'attachment; filename="hana-bulk-websites-template.xlsx"',
      "cache-control": "no-store",
    },
  });
}
