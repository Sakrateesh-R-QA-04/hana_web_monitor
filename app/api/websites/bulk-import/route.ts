/**
 * POST /api/websites/bulk-import
 *   multipart/form-data: { file: <.xlsx> }
 *
 * Bulk-creates websites from an Excel workbook with two columns:
 *
 *   | Live URL                  | Staging URL                          |
 *   |---------------------------|--------------------------------------|
 *   | https://acme.com          | https://staging.acme.com             |
 *   | https://www.florist.io    | (blank — staging is optional)        |
 *
 * Column names are matched case-insensitively against any reasonable
 * alias: "live url" / "production url" / "base url" → live, and
 * "staging url" / "staging" → staging. The header row is required.
 *
 * Each row becomes one `createWebsite` call:
 *   * `name` is auto-derived from the live URL hostname (e.g.
 *     "https://www.florist.io" → "florist.io"). Users can rename later.
 *   * Everything else uses the schema defaults (5-min interval,
 *     threshold 2, etc.).
 *
 * Response shape (always 200, individual rows can fail or be skipped):
 *   {
 *     total: number,
 *     created: number,
 *     skipped: number,   // duplicates (in-file or already in DB)
 *     failed: number,
 *     results: Array<{
 *       row: number,         // 1-based excel row index (excludes header)
 *       live_url: string,
 *       staging_url: string | null,
 *       status: "created" | "skipped" | "failed",
 *       website_id?: string,    // populated for created + skipped (DB hit)
 *       error?: string,         // short reason for skipped/failed rows
 *     }>
 *   }
 *
 * If the file itself is unreadable (no header, wrong type, etc.) we
 * return HTTP 400 with `{ error }`.
 */
import { NextResponse, type NextRequest } from "next/server";
import ExcelJS from "exceljs";
import { requireApiAuth } from "@/lib/auth";
import {
  createWebsite,
  getWebsiteByBaseUrl,
  websiteInputSchema,
} from "@/services/websites";
import { dedupeUrlKey } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// 4 MB safety cap so a malicious upload can't blow up the worker.
const MAX_BYTES = 4 * 1024 * 1024;

type RowOutcome = {
  row: number;
  live_url: string;
  staging_url: string | null;
  status: "created" | "skipped" | "failed";
  website_id?: string;
  // When status === "skipped" or "failed", `error` carries a short
  // human-readable reason ("Already exists", "Bad URL", etc.).
  error?: string;
};

// Map a wide range of plausible header strings to our two canonical fields.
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

function normaliseHeader(s: unknown): string {
  return String(s ?? "").trim().toLowerCase();
}

function deriveNameFromUrl(url: string): string {
  try {
    const u = new URL(url);
    // Strip leading "www." but keep the rest of the hostname; the
    // user can rename via the Edit modal later if they want something
    // friendlier.
    return u.hostname.replace(/^www\./i, "").slice(0, 80) || u.hostname;
  } catch {
    return url.slice(0, 80);
  }
}

function isHttpUrl(s: string): boolean {
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Read the first worksheet and return a list of (live, staging) pairs
 * along with the 1-based row index (excluding the header).
 *
 * Throws when the header row is missing or doesn't contain a
 * recognisable "live url" column.
 */
function parseWorkbook(
  buffer: Buffer
): Promise<Array<{ row: number; live: string; staging: string | null }>> {
  return new Promise(async (resolve, reject) => {
    try {
      const wb = new ExcelJS.Workbook();
      // exceljs accepts ArrayBuffer-ish; Buffer works via its .buffer view.
      await wb.xlsx.load(buffer as unknown as ArrayBuffer);
      const ws = wb.worksheets[0];
      if (!ws) {
        reject(new Error("Workbook contains no sheets."));
        return;
      }

      // Locate header row (first non-empty row) and the two columns.
      let headerRow: ExcelJS.Row | null = null;
      ws.eachRow({ includeEmpty: false }, (row) => {
        if (!headerRow) headerRow = row;
      });
      if (!headerRow) {
        reject(new Error("Workbook is empty — no header row found."));
        return;
      }

      let liveCol = -1;
      let stagingCol = -1;
      (headerRow as ExcelJS.Row).eachCell(
        { includeEmpty: false },
        (cell, colNumber) => {
          const h = normaliseHeader(cell.value);
          if (LIVE_HEADERS.has(h) && liveCol === -1) liveCol = colNumber;
          else if (STAGING_HEADERS.has(h) && stagingCol === -1)
            stagingCol = colNumber;
        }
      );

      if (liveCol === -1) {
        reject(
          new Error(
            'No "Live URL" column found. Use the downloadable template, or rename your column to "Live URL".'
          )
        );
        return;
      }

      const headerRowNumber = (headerRow as ExcelJS.Row).number;
      const out: Array<{ row: number; live: string; staging: string | null }> = [];
      ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
        if (rowNumber === headerRowNumber) return;
        const liveCell = row.getCell(liveCol);
        const live = String(liveCell.text ?? liveCell.value ?? "").trim();
        if (!live) return; // skip blank rows silently
        const staging =
          stagingCol > 0
            ? String(
                row.getCell(stagingCol).text ??
                  row.getCell(stagingCol).value ??
                  ""
              ).trim() || null
            : null;
        out.push({ row: rowNumber - headerRowNumber, live, staging });
      });

      resolve(out);
    } catch (e) {
      reject(e);
    }
  });
}

export async function POST(req: NextRequest) {
  const unauth = await requireApiAuth();
  if (unauth) return unauth;

  // 1. Accept the upload
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json(
      { error: "Expected multipart/form-data with a `file` field." },
      { status: 400 }
    );
  }
  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json(
      { error: "Missing `file` upload." },
      { status: 400 }
    );
  }
  if (file.size === 0) {
    return NextResponse.json({ error: "File is empty." }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json(
      { error: `File too large (max ${MAX_BYTES / 1024 / 1024} MB).` },
      { status: 400 }
    );
  }

  // 2. Parse the workbook
  let rows: Array<{ row: number; live: string; staging: string | null }>;
  try {
    const buf = Buffer.from(await file.arrayBuffer());
    rows = await parseWorkbook(buf);
  } catch (e) {
    return NextResponse.json(
      { error: (e as Error).message ?? "Failed to parse Excel file." },
      { status: 400 }
    );
  }

  if (rows.length === 0) {
    return NextResponse.json(
      {
        error:
          "Workbook has a header row but no data rows. Add at least one Live URL.",
      },
      { status: 400 }
    );
  }

  // 3. Create one website per row, capturing per-row outcomes.
  //    Dedupe in two layers:
  //      a. Track keys already seen in THIS upload — same URL twice
  //         in the file → skip the second one.
  //      b. Check the DB for an existing site with that URL — already
  //         in the system → skip.
  const seenInFile = new Map<string, number>(); // key → first row index
  const results: RowOutcome[] = [];
  let created = 0;
  let skipped = 0;
  let failed = 0;
  for (const r of rows) {
    if (!isHttpUrl(r.live)) {
      failed++;
      results.push({
        row: r.row,
        live_url: r.live,
        staging_url: r.staging,
        status: "failed",
        error: "Live URL is not a valid http(s) URL.",
      });
      continue;
    }
    if (r.staging && !isHttpUrl(r.staging)) {
      failed++;
      results.push({
        row: r.row,
        live_url: r.live,
        staging_url: r.staging,
        status: "failed",
        error: "Staging URL is not a valid http(s) URL.",
      });
      continue;
    }

    // (a) in-file duplicate?
    const key = dedupeUrlKey(r.live);
    const firstRow = seenInFile.get(key);
    if (firstRow !== undefined) {
      skipped++;
      results.push({
        row: r.row,
        live_url: r.live,
        staging_url: r.staging,
        status: "skipped",
        error: `Duplicate of row ${firstRow} in this file.`,
      });
      continue;
    }
    seenInFile.set(key, r.row);

    // (b) already in the DB?
    try {
      const existing = await getWebsiteByBaseUrl(r.live);
      if (existing) {
        skipped++;
        results.push({
          row: r.row,
          live_url: r.live,
          staging_url: r.staging,
          status: "skipped",
          website_id: existing.id,
          error: `Already exists as "${existing.name}".`,
        });
        continue;
      }
    } catch (e) {
      failed++;
      results.push({
        row: r.row,
        live_url: r.live,
        staging_url: r.staging,
        status: "failed",
        error: `Lookup failed: ${(e as Error).message?.slice(0, 150) ?? "error"}`,
      });
      continue;
    }

    const name = deriveNameFromUrl(r.live);
    try {
      // Run through the schema so all the optional fields collapse
      // into their defaults (interval=5min, threshold=2, etc.) — same
      // path the single-add API uses.
      const parsed = websiteInputSchema.parse({
        name,
        base_url: r.live,
        staging_url: r.staging,
      });
      const w = await createWebsite(parsed);
      created++;
      results.push({
        row: r.row,
        live_url: r.live,
        staging_url: r.staging,
        status: "created",
        website_id: w.id,
      });
    } catch (e) {
      failed++;
      results.push({
        row: r.row,
        live_url: r.live,
        staging_url: r.staging,
        status: "failed",
        error: (e as Error).message?.slice(0, 200) ?? "Insert failed",
      });
    }
  }

  return NextResponse.json({
    total: rows.length,
    created,
    skipped,
    failed,
    results,
  });
}
