/**
 * End-to-end smoke for /api/websites/bulk-import:
 *   1. Generate a small in-memory XLSX with two rows (one with staging,
 *      one without, one invalid URL to exercise the failure branch).
 *   2. Parse it the same way the API does.
 *   3. Render the per-row outcomes (without actually inserting — we
 *      reuse the parser only). Lets us confirm the workbook-reading
 *      path works against various inputs.
 */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import ExcelJS from "exceljs";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

async function buildSampleXlsx(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Websites");
  ws.columns = [
    { header: "Live URL", key: "live" },
    { header: "Staging URL", key: "staging" },
  ];
  ws.addRow({ live: "https://www.example.com", staging: "https://staging.example.com" });
  ws.addRow({ live: "https://acme.co.uk", staging: "" });
  ws.addRow({ live: "not-a-url", staging: "" });
  ws.addRow({ live: "", staging: "" }); // blank row — should be skipped
  const arr = await wb.xlsx.writeBuffer();
  return Buffer.from(arr as ArrayBuffer);
}

const LIVE_HEADERS = new Set([
  "live url",
  "live",
  "production url",
  "production",
  "prod url",
  "prod",
  "base url",
  "base",
  "url",
  "website",
  "website url",
]);
const STAGING_HEADERS = new Set([
  "staging url",
  "staging",
  "stage url",
  "stage",
  "test url",
  "uat",
  "uat url",
]);

function isHttpUrl(s: string): boolean {
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

async function parse(buf: Buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  const ws = wb.worksheets[0]!;
  let headerRow: ExcelJS.Row | null = null;
  ws.eachRow({ includeEmpty: false }, (row) => {
    if (!headerRow) headerRow = row;
  });
  if (!headerRow) throw new Error("no header");
  let liveCol = -1;
  let stagingCol = -1;
  (headerRow as ExcelJS.Row).eachCell({ includeEmpty: false }, (cell, n) => {
    const h = String(cell.value ?? "").trim().toLowerCase();
    if (LIVE_HEADERS.has(h) && liveCol === -1) liveCol = n;
    else if (STAGING_HEADERS.has(h) && stagingCol === -1) stagingCol = n;
  });
  const rows: Array<{ row: number; live: string; staging: string | null }> = [];
  const headerRowNumber = (headerRow as ExcelJS.Row).number;
  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === headerRowNumber) return;
    const live = String(row.getCell(liveCol).text ?? row.getCell(liveCol).value ?? "").trim();
    if (!live) return;
    const staging =
      stagingCol > 0
        ? String(row.getCell(stagingCol).text ?? row.getCell(stagingCol).value ?? "").trim() || null
        : null;
    rows.push({ row: rowNumber - headerRowNumber, live, staging });
  });
  return rows;
}

async function main() {
  console.log("→ Generating sample workbook…");
  const buf = await buildSampleXlsx();
  console.log(`   ${buf.length} bytes`);

  console.log("\n→ Parsing as the API would:");
  const rows = await parse(buf);
  for (const r of rows) {
    const validLive = isHttpUrl(r.live);
    const validStaging = !r.staging || isHttpUrl(r.staging);
    const verdict =
      validLive && validStaging
        ? "✓ would create"
        : `✗ ${!validLive ? "bad live URL" : "bad staging URL"}`;
    console.log(
      `   row ${r.row}: live=${r.live.padEnd(30)} staging=${(r.staging ?? "—").padEnd(30)} → ${verdict}`
    );
  }
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
