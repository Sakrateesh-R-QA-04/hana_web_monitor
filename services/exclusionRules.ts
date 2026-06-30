/**
 * User-defined exclusion rules — patterns that filter URLs out of the
 * monitored route set at sitemap-sync time. Persisted in
 * dbo.hwm_exclusion_rules; matches are audited in dbo.hwm_exclusion_matches so
 * the dashboard can show "last N URLs excluded".
 *
 * This service does the JS-side pattern matching too — the same SQL
 * LIKE syntax is translated to a regex so we don't need a round-trip
 * for each sitemap entry. Wildcards: `%` for any chars, `_` for one.
 *
 * Layering with the hardcoded `//` filter in services/sitemap.ts:
 *   - sitemap.ts's hardcoded double-slash check ALWAYS runs (system
 *     invariant).
 *   - User-defined rules are ADDITIVE on top of that, applied by the
 *     callers AFTER fetchSitemapPaths returns. The user can never
 *     break the baseline `//` protection by deleting rules.
 */
import { db } from "@/db";
import { sql } from "kysely";

export interface ExclusionRule {
  id: number;
  pattern: string;
  description: string | null;
  website_id: string | null;
  is_active: boolean;
  created_by: string | null;
  created_at: string;
}

export interface ExclusionRuleListItem extends ExclusionRule {
  website_name: string | null;
  match_count: number;
}

export interface RecentExclusion {
  id: number;
  rule_id: number;
  pattern: string;
  website_id: string;
  website_name: string;
  matched_url: string;
  matched_at: string;
}

/**
 * Translate a SQL LIKE pattern (with % wildcards) into an anchored
 * case-insensitive regex.
 *
 *   '%//%'        → /^.*\/\/.*$/i
 *   '%florist-/%' → /^.*\/florist-\/.*$/i
 *
 * Special LIKE chars `[` `]` are NOT supported here (rare in practice
 * and would complicate the conversion). Other regex metachars are
 * escaped so they're matched literally.
 */
export function likeToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\?*]/g, "\\$&");
  const body = escaped.replace(/%/g, ".*").replace(/_/g, ".");
  return new RegExp("^" + body + "$", "i");
}

export async function listRules(): Promise<ExclusionRuleListItem[]> {
  const rows = await sql<ExclusionRuleListItem>`
    SELECT
      r.id, r.pattern, r.description, r.website_id, r.is_active,
      r.created_by,
      CONVERT(NVARCHAR(30), r.created_at, 127) AS created_at,
      w.name AS website_name,
      (SELECT COUNT_BIG(*) FROM dbo.hwm_exclusion_matches m WITH (READUNCOMMITTED)
        WHERE m.rule_id = r.id) AS match_count
    FROM dbo.hwm_exclusion_rules r WITH (READUNCOMMITTED)
    LEFT JOIN dbo.hwm_websites w WITH (READUNCOMMITTED) ON w.id = r.website_id
    ORDER BY r.created_at DESC
  `.execute(db);
  return rows.rows;
}

export async function createRule(input: {
  pattern: string;
  description?: string | null;
  website_id?: string | null;
  created_by?: string | null;
}): Promise<{ id: number }> {
  const pattern = input.pattern.trim();
  if (!pattern) throw new Error("pattern is required");
  // Validate the pattern is convertible — surfaces a bad regex sooner.
  likeToRegex(pattern);
  const res = await db
    .insertInto("hwm_exclusion_rules")
    .values({
      pattern,
      description: input.description ?? null,
      website_id: input.website_id ?? null,
      created_by: input.created_by ?? null,
    })
    .output(["inserted.id"])
    .executeTakeFirstOrThrow();
  return { id: Number(res.id) };
}

export async function deleteRule(id: number): Promise<void> {
  await db
    .deleteFrom("hwm_exclusion_rules")
    .where("id", "=", id)
    .execute();
}

export async function listRecentExclusions(
  limit = 10
): Promise<RecentExclusion[]> {
  const rows = await sql<RecentExclusion>`
    SELECT TOP (${limit})
      m.id,
      m.rule_id,
      r.pattern,
      m.website_id,
      w.name AS website_name,
      m.matched_url,
      CONVERT(NVARCHAR(30), m.matched_at, 127) AS matched_at
    FROM dbo.hwm_exclusion_matches m WITH (READUNCOMMITTED)
    JOIN dbo.hwm_exclusion_rules r WITH (READUNCOMMITTED) ON r.id = m.rule_id
    JOIN dbo.hwm_websites        w WITH (READUNCOMMITTED) ON w.id = m.website_id
    ORDER BY m.matched_at DESC
  `.execute(db);
  return rows.rows;
}

/**
 * Filter a list of sitemap paths against the active user-defined
 * exclusion rules for one website. Returns the kept paths AND inserts
 * one dbo.hwm_exclusion_matches row for every path that got dropped so the
 * dashboard can show recent activity.
 *
 * Pulls rules per call (no caching) — fine because this fires at most
 * once per website per sitemap sync (~every 15 min) and the rules
 * table is tiny.
 */
export async function filterPathsByRules(
  websiteId: string,
  baseUrl: string,
  paths: string[]
): Promise<{ kept: string[]; rejected: number }> {
  if (paths.length === 0) return { kept: [], rejected: 0 };

  const activeRules = await db
    .selectFrom("hwm_exclusion_rules")
    .select(["id", "pattern", "website_id"])
    .where("is_active", "=", true)
    .where((eb) =>
      eb.or([
        eb("website_id", "is", null),
        eb("website_id", "=", websiteId),
      ])
    )
    .execute();
  if (activeRules.length === 0) return { kept: paths, rejected: 0 };

  const compiledRules = activeRules.map((r) => ({
    id: r.id,
    regex: likeToRegex(r.pattern),
  }));

  const kept: string[] = [];
  const matchInserts: { rule_id: number; matched_url: string }[] = [];
  for (const p of paths) {
    let matchedRule: number | null = null;
    for (const r of compiledRules) {
      if (r.regex.test(p)) {
        matchedRule = r.id;
        break;
      }
    }
    if (matchedRule !== null) {
      // Resolve the matched URL absolutely so the audit trail is
      // self-contained (path alone is ambiguous across sites).
      let absolute: string;
      try {
        absolute = new URL(p, baseUrl).toString();
      } catch {
        absolute = p;
      }
      matchInserts.push({ rule_id: matchedRule, matched_url: absolute });
    } else {
      kept.push(p);
    }
  }

  if (matchInserts.length > 0) {
    // Fire-and-forget — match audit is a nice-to-have. We don't want
    // to abort a sitemap sync because audit insertion fails.
    try {
      await db
        .insertInto("hwm_exclusion_matches")
        .values(
          matchInserts.map((m) => ({
            rule_id: m.rule_id,
            website_id: websiteId,
            matched_url: m.matched_url,
          }))
        )
        .execute();
    } catch (e) {
      console.error("[exclusion-rules] match insert failed", e);
    }
  }

  return { kept, rejected: matchInserts.length };
}
