/**
 * Verifies every entry in `website.redirect_map` actually 301/308 redirects.
 * Runs only when the map has ≥1 entry — empty map skips the rule entirely
 * so sites without a migration plan never see this rule.
 *
 * Emission model: one aggregated `old-url-redirects` issue per audit listing
 * all failures. Same pattern as `broken-links` in seoAdvanced.ts — avoids
 * flooding the report with N issues when a site has 100+ old URLs.
 */
import type {
  SeoEnvironment,
  SeoIssueMetadata,
  SeoSeverity,
  Website,
} from "@/types/database";
import { guideForRule } from "@/services/seoRuleCatalog";

type IssueInput = {
  audit_id: string;
  website_id: string;
  route_id: string | null;
  category: string;
  rule: string;
  severity: SeoSeverity;
  title: string;
  detail: string | null;
  metadata: SeoIssueMetadata | null;
};

const STAGING_OVERRIDE: SeoSeverity | undefined = "info";
const FETCH_TIMEOUT_MS = 10_000;
const CONCURRENCY = 6;

async function headNoFollow(url: string): Promise<Response | null> {
  try {
    return await fetch(url, {
      method: "HEAD",
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { "user-agent": "MonitoringSystemBot/1.0 (+SEO audit)" },
    });
  } catch {
    return null;
  }
}

async function getOk(url: string): Promise<Response | null> {
  try {
    return await fetch(url, {
      method: "HEAD",
      redirect: "follow",
      cache: "no-store",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { "user-agent": "MonitoringSystemBot/1.0 (+SEO audit)" },
    });
  } catch {
    return null;
  }
}

type CheckResult = {
  old: string;
  expected: string | null;
  finalStatus: number | null;
  location: string | null;
  outcome: "pass" | "warn" | "fail";
  message: string;
};

async function checkEntry(
  baseUrl: string,
  entry: { old: string; expected?: string | null }
): Promise<CheckResult> {
  let oldAbs: string;
  let expectedAbs: string | null = null;
  try {
    oldAbs = new URL(entry.old, baseUrl).toString();
  } catch {
    return {
      old: entry.old,
      expected: entry.expected ?? null,
      finalStatus: null,
      location: null,
      outcome: "fail",
      message: "old path is not a valid URL/pathname",
    };
  }
  if (entry.expected) {
    try {
      expectedAbs = new URL(entry.expected, baseUrl).toString();
    } catch {
      expectedAbs = null;
    }
  }

  const res = await headNoFollow(oldAbs);
  if (!res) {
    return {
      old: entry.old,
      expected: entry.expected ?? null,
      finalStatus: null,
      location: null,
      outcome: "fail",
      message: "Request failed (connection error or timeout)",
    };
  }

  const loc = res.headers.get("location") ?? "";
  const status = res.status;

  // 200 OK — the old path still serves content. That's a fail for a
  // redirect check, since the whole point is that the old URL should be
  // gone.
  if (status >= 200 && status < 300) {
    return {
      old: entry.old,
      expected: entry.expected ?? null,
      finalStatus: status,
      location: null,
      outcome: "fail",
      message: `Returns HTTP ${status} — old path still live, no redirect`,
    };
  }

  if (status < 300 || status >= 400) {
    return {
      old: entry.old,
      expected: entry.expected ?? null,
      finalStatus: status,
      location: loc || null,
      outcome: "fail",
      message: `HTTP ${status}${loc ? ` (Location: ${loc})` : ""}`,
    };
  }

  // 3xx — have a Location header ideally.
  if (!loc) {
    return {
      old: entry.old,
      expected: entry.expected ?? null,
      finalStatus: status,
      location: null,
      outcome: "fail",
      message: `HTTP ${status} but no Location header`,
    };
  }

  // Resolve the Location header against the original URL (some servers
  // emit relative URIs per RFC 7231).
  let target: string;
  try {
    target = new URL(loc, oldAbs).toString();
  } catch {
    target = loc;
  }

  // If we were given an expected destination, verify it.
  if (expectedAbs) {
    // Normalise trailing slashes for comparison.
    const norm = (u: string) => u.replace(/\/+$/, "");
    if (norm(target) !== norm(expectedAbs)) {
      return {
        old: entry.old,
        expected: entry.expected ?? null,
        finalStatus: status,
        location: target,
        outcome: "fail",
        message: `Redirects to ${target}, expected ${expectedAbs}`,
      };
    }
  }

  // Finally: verify the destination isn't itself a 404.
  const destRes = await getOk(target);
  if (!destRes) {
    return {
      old: entry.old,
      expected: entry.expected ?? null,
      finalStatus: status,
      location: target,
      outcome: "warn",
      message: `Redirects to ${target} — destination unreachable`,
    };
  }
  if (destRes.status >= 400) {
    return {
      old: entry.old,
      expected: entry.expected ?? null,
      finalStatus: status,
      location: target,
      outcome: "fail",
      message: `Redirects to ${target} — destination returns HTTP ${destRes.status}`,
    };
  }

  // All good. 302/307 are valid redirects but not permanent — warn.
  const permanent = status === 301 || status === 308;
  return {
    old: entry.old,
    expected: entry.expected ?? null,
    finalStatus: status,
    location: target,
    outcome: permanent ? "pass" : "warn",
    message: permanent
      ? `${status} → ${target}`
      : `${status} → ${target} (use 301 for permanent)`,
  };
}

export async function runRedirectChecks(
  auditId: string,
  website: Website,
  env: SeoEnvironment = "live"
): Promise<IssueInput[]> {
  const map = Array.isArray(website.redirect_map) ? website.redirect_map : [];
  if (map.length === 0) return [];

  // Run with bounded concurrency.
  const results: CheckResult[] = [];
  let i = 0;
  async function worker() {
    while (i < map.length) {
      const idx = i++;
      const r = await checkEntry(website.base_url, map[idx]);
      results.push(r);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  const passes = results.filter((r) => r.outcome === "pass").length;
  const warns = results.filter((r) => r.outcome === "warn").length;
  const fails = results.filter((r) => r.outcome === "fail").length;

  let severity: SeoSeverity =
    fails > 0 ? "fail" : warns > 0 ? "warn" : "pass";
  if (env === "staging" && STAGING_OVERRIDE) severity = STAGING_OVERRIDE;

  const title =
    fails > 0
      ? `${fails} of ${map.length} redirects broken`
      : warns > 0
        ? `${warns} of ${map.length} redirects need attention`
        : `All ${map.length} redirects working`;

  const detail =
    fails > 0 || warns > 0
      ? results
          .filter((r) => r.outcome !== "pass")
          .slice(0, 3)
          .map((r) => `${r.old} — ${r.message}`)
          .join(" | ")
      : null;

  // Full evidence: list every non-pass result with its message.
  const evidence =
    results.filter((r) => r.outcome !== "pass").length > 0
      ? results
          .filter((r) => r.outcome !== "pass")
          .slice(0, 20)
          .map((r) => `[${r.outcome.toUpperCase()}] ${r.old} — ${r.message}`)
          .join("\n")
      : null;

  const guide = guideForRule("old-url-redirects");
  return [
    {
      audit_id: auditId,
      website_id: website.id,
      route_id: null,
      category: "Go-Live Checklist",
      rule: "old-url-redirects",
      severity,
      title,
      detail,
      metadata: {
        current_value: `${passes} pass · ${warns} warn · ${fails} fail (of ${map.length} checked)`,
        expected_value: "All entries 301/308 to a working destination",
        location: `${map.length} redirect(s) in website.redirect_map`,
        evidence,
        fix: guide.fix ?? null,
        why: guide.why ?? null,
        reference_url: guide.reference_url ?? null,
      },
    },
  ];
}
