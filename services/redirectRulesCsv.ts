/**
 * Per-site rules.csv fetcher.
 *
 * Convention: every website may host a `rules.csv` at the root path
 * (`<base_url>/rules.csv`). A per-site override URL can be stored in
 * `dbo.hwm_website_rules_csv_status.rules_csv_url`.
 *
 * CSV format (header optional):
 *
 *   old_url,new_url
 *   /old-path-a,/new-path-a
 *   https://site.com/old,https://site.com/new
 *
 * Both relative paths and absolute URLs are accepted. The parser
 * tolerates quoted fields, surrounding whitespace, and `#` comment
 * lines. A header row is detected heuristically (first row's first
 * cell looking like 'old_url' / 'from' / 'source' etc.) and skipped.
 *
 * This service is purely additive — nothing in this module mutates
 * the existing routes/monitoring_logs/alerts paths. The application
 * uses `isUrlInRulesCsv()` as an additional filter in the
 * immediate-Slack flush; everything else is unaware of these rules.
 */
import { db } from "@/db";
import { sql } from "kysely";

const FETCH_TIMEOUT_MS = 10_000;

export interface RedirectRulePair {
  old_url: string;
  new_url: string;
}

export type RulesCsvFetchStatus = "ok" | "not_found" | "error";

export interface RulesCsvFetchResult {
  status: RulesCsvFetchStatus;
  url: string;
  rules: RedirectRulePair[];
  error: string | null;
}

/**
 * Parse a CSV body into RedirectRulePair[]. Tolerant of quoting,
 * comment lines, and the header row.
 */
export function parseRulesCsv(body: string): RedirectRulePair[] {
  const out: RedirectRulePair[] = [];
  const lines = body.split(/\r?\n/);
  let isFirst = true;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const cells = splitCsvLine(line);
    if (cells.length < 2) {
      isFirst = false;
      continue;
    }
    const a = cells[0].trim();
    const b = cells[1].trim();
    if (isFirst) {
      isFirst = false;
      // Detect a header row — first cell looks like a column name.
      if (
        /^(old[_ ]?url|old[_ ]?path|from|source|legacy)$/i.test(a) ||
        /^(new[_ ]?url|new[_ ]?path|to|target|destination|redirect)$/i.test(b)
      ) {
        continue;
      }
    }
    if (!a || !b) continue;
    out.push({ old_url: a, new_url: b });
  }
  return out;
}

/**
 * Minimal CSV line splitter. Handles double-quoted cells (RFC-style).
 * Doesn't try to be fully RFC4180-compliant; covers the common cases
 * publishers actually produce.
 */
function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQuotes) {
      if (c === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += c;
      }
    } else {
      if (c === ",") {
        cells.push(cur);
        cur = "";
      } else if (c === '"') {
        inQuotes = true;
      } else {
        cur += c;
      }
    }
  }
  cells.push(cur);
  return cells;
}

/**
 * Resolve the effective rules.csv URL for a website. Reads the
 * per-site override from website_rules_csv_status; falls back to
 * `<base_url>/rules.csv`.
 */
export async function resolveRulesCsvUrl(
  websiteId: string,
  baseUrl: string
): Promise<string> {
  const row = await db
    .selectFrom("hwm_website_rules_csv_status")
    .select("rules_csv_url")
    .where("website_id", "=", websiteId)
    .executeTakeFirst();
  if (row?.rules_csv_url) return row.rules_csv_url;
  try {
    return new URL("/rules.csv", baseUrl).toString();
  } catch {
    return baseUrl.replace(/\/+$/, "") + "/rules.csv";
  }
}

/**
 * Fetch a website's rules.csv (using the per-site override if set,
 * otherwise default `<base_url>/rules.csv`), parse it, and DELETE
 * existing rules + INSERT the new ones in a single transaction.
 * Updates the per-site status row with the outcome.
 *
 * Non-throwing: every failure path returns a status object instead
 * of raising, so the auto-sync hook in sitemapSync can fire-and-forget.
 */
export async function fetchAndStoreRulesCsv(
  websiteId: string,
  baseUrl: string
): Promise<RulesCsvFetchResult> {
  const url = await resolveRulesCsvUrl(websiteId, baseUrl);
  const now = new Date();

  let body: string | null = null;
  let httpStatus: number | null = null;
  let fetchError: string | null = null;

  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "follow",
      cache: "no-store",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { "user-agent": "MonitoringSystemBot/1.0 (+rules.csv)" },
    });
    httpStatus = res.status;
    if (res.ok) {
      body = await res.text();
    } else if (res.status !== 404) {
      fetchError = `HTTP ${res.status}`;
    }
  } catch (e) {
    fetchError = e instanceof Error ? e.message : String(e);
  }

  // 404 → not_found (the publisher simply doesn't expose one).
  if (httpStatus === 404) {
    await upsertStatus(websiteId, url, "not_found", null, 0, now);
    return { status: "not_found", url, rules: [], error: null };
  }

  // Other network/HTTP failure.
  if (fetchError || body === null) {
    await upsertStatus(
      websiteId,
      url,
      "error",
      fetchError ?? "no response body",
      0,
      now
    );
    return {
      status: "error",
      url,
      rules: [],
      error: fetchError ?? "no response body",
    };
  }

  const rules = parseRulesCsv(body);

  try {
    await db.transaction().execute(async (trx) => {
      await trx
        .deleteFrom("hwm_website_redirect_rules")
        .where("website_id", "=", websiteId)
        .execute();
      if (rules.length > 0) {
        await trx
          .insertInto("hwm_website_redirect_rules")
          .values(
            rules.map((r) => ({
              website_id: websiteId,
              old_url: r.old_url,
              new_url: r.new_url,
            }))
          )
          .execute();
      }
      await upsertStatusInTrx(trx, websiteId, url, "ok", null, rules.length, now);
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await upsertStatus(websiteId, url, "error", `DB write: ${msg}`, 0, now);
    return { status: "error", url, rules: [], error: msg };
  }

  return { status: "ok", url, rules, error: null };
}

async function upsertStatus(
  websiteId: string,
  url: string,
  status: string,
  error: string | null,
  count: number,
  now: Date
) {
  await sql`
    MERGE dbo.hwm_website_rules_csv_status AS t
    USING (SELECT ${websiteId} AS website_id) AS s
      ON t.website_id = s.website_id
    WHEN MATCHED THEN UPDATE SET
      rules_csv_url     = ${url},
      last_attempted_at = ${now},
      last_status       = ${status},
      last_error        = ${error},
      rule_count        = ${count}
    WHEN NOT MATCHED THEN
      INSERT (website_id, rules_csv_url, last_attempted_at, last_status, last_error, rule_count)
      VALUES (${websiteId}, ${url}, ${now}, ${status}, ${error}, ${count});
  `.execute(db);
}

async function upsertStatusInTrx(
  trx: typeof db,
  websiteId: string,
  url: string,
  status: string,
  error: string | null,
  count: number,
  now: Date
) {
  await sql`
    MERGE dbo.hwm_website_rules_csv_status AS t
    USING (SELECT ${websiteId} AS website_id) AS s
      ON t.website_id = s.website_id
    WHEN MATCHED THEN UPDATE SET
      rules_csv_url     = ${url},
      last_attempted_at = ${now},
      last_status       = ${status},
      last_error        = ${error},
      rule_count        = ${count}
    WHEN NOT MATCHED THEN
      INSERT (website_id, rules_csv_url, last_attempted_at, last_status, last_error, rule_count)
      VALUES (${websiteId}, ${url}, ${now}, ${status}, ${error}, ${count});
  `.execute(trx);
}

/**
 * List the loaded rules for one website. Powers the "Redirection
 * logs" card on the website detail page.
 */
export async function listRulesForWebsite(
  websiteId: string
): Promise<RedirectRulePair[]> {
  const rows = await db
    .selectFrom("hwm_website_redirect_rules")
    .select(["old_url", "new_url"])
    .where("website_id", "=", websiteId)
    .orderBy("old_url", "asc")
    .execute();
  return rows;
}

export interface RulesCsvStatus {
  rules_csv_url: string | null;
  last_attempted_at: string | null;
  last_status: string | null;
  last_error: string | null;
  rule_count: number;
}

export async function getRulesCsvStatus(
  websiteId: string
): Promise<RulesCsvStatus | null> {
  const row = await db
    .selectFrom("hwm_website_rules_csv_status")
    .selectAll()
    .where("website_id", "=", websiteId)
    .executeTakeFirst();
  if (!row) return null;
  return {
    rules_csv_url: row.rules_csv_url,
    last_attempted_at: row.last_attempted_at as string | null,
    last_status: row.last_status,
    last_error: row.last_error,
    rule_count: Number(row.rule_count),
  };
}

/**
 * Cheap path-only check: does any of the website's rules.csv entries
 * have an `old_url` whose path matches the probed URL's path?
 *
 * Used by the immediate-Slack filter to suppress alerts on URLs the
 * publisher has explicitly listed as intentionally redirected. Match
 * is on URL path (case-insensitive, trailing-slash insensitive) —
 * not on host, so the user doesn't have to write fully-qualified URLs
 * in the CSV.
 */
export async function isUrlInRulesCsv(
  websiteId: string,
  probedFullUrl: string
): Promise<boolean> {
  const rows = await db
    .selectFrom("hwm_website_redirect_rules")
    .select(["old_url"])
    .where("website_id", "=", websiteId)
    .execute();
  if (rows.length === 0) return false;

  let probedPath: string;
  try {
    probedPath = normalizePath(new URL(probedFullUrl).pathname);
  } catch {
    probedPath = normalizePath(probedFullUrl);
  }
  for (const r of rows) {
    let rulePath: string;
    try {
      const u = new URL(r.old_url, probedFullUrl);
      rulePath = normalizePath(u.pathname);
    } catch {
      rulePath = normalizePath(r.old_url);
    }
    if (rulePath === probedPath) return true;
  }
  return false;
}

function normalizePath(p: string): string {
  const stripped = p.replace(/\/+$/, "") || "/";
  return stripped.toLowerCase();
}
