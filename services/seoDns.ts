/**
 * DNS / email-deliverability checks. Runs entirely against Node's built-in
 * `dns.promises` — no API keys, no network dependencies beyond the public
 * DNS resolver configured on the runtime.
 *
 * Rules emitted (site-level, one each per audit):
 *   - dns-a-record    : apex has public IPv4
 *   - dns-cname       : www has CNAME or A
 *   - dns-mx-records  : apex has MX — email delivery configured
 *   - dns-spf         : apex TXT contains v=spf1
 *   - dns-dmarc       : _dmarc.{apex} TXT contains v=DMARC1
 *
 * Each check is individually try/catch-wrapped so one NXDOMAIN doesn't
 * break the others. All queries are bounded by a 5 second timeout.
 */
import { promises as dns } from "dns";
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

/**
 * Staging override map — DNS checks almost always produce noise on staging
 * (which often uses auto-managed Azure / Vercel subdomains that lack MX,
 * SPF, or DMARC because email isn't routed through staging). Downgrade to
 * info so the whole DNS category doesn't light up red for staging audits.
 */
const STAGING_SEVERITY_OVERRIDES: Record<string, SeoSeverity> = {
  "dns-a-record": "info",
  "dns-cname": "info",
  "dns-mx-records": "info",
  "dns-spf": "info",
  "dns-dmarc": "info",
};

type IssueFields = Omit<IssueInput, "audit_id" | "website_id" | "metadata"> & {
  metadata?: SeoIssueMetadata | null;
};

function makeIssue(
  auditId: string,
  websiteId: string,
  fields: IssueFields,
  env: SeoEnvironment = "live"
): IssueInput {
  const guide = guideForRule(fields.rule);
  const perIssue = fields.metadata ?? {};
  const merged: SeoIssueMetadata = {
    current_value: perIssue.current_value ?? null,
    expected_value: perIssue.expected_value ?? guide.expected ?? null,
    location: perIssue.location ?? guide.where ?? null,
    evidence: perIssue.evidence ?? null,
    fix: perIssue.fix ?? guide.fix ?? null,
    why: perIssue.why ?? guide.why ?? null,
    reference_url: perIssue.reference_url ?? guide.reference_url ?? null,
  };
  const hasAnyContent = Object.values(merged).some(
    (v) => v !== null && v !== undefined && v !== ""
  );
  const severity =
    env === "staging"
      ? STAGING_SEVERITY_OVERRIDES[fields.rule] ?? fields.severity
      : fields.severity;
  return {
    audit_id: auditId,
    website_id: websiteId,
    route_id: fields.route_id,
    category: fields.category,
    rule: fields.rule,
    severity,
    title: fields.title,
    detail: fields.detail,
    metadata: hasAnyContent ? merged : null,
  };
}

const DNS_TIMEOUT_MS = 5_000;

function withTimeout<T>(p: Promise<T>, ms = DNS_TIMEOUT_MS): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("DNS timeout")), ms)
    ),
  ]);
}

/**
 * IPv4 private / reserved ranges that shouldn't count as a valid public A
 * record for a live website:
 *   10.0.0.0/8       — RFC 1918
 *   172.16.0.0/12    — RFC 1918
 *   192.168.0.0/16   — RFC 1918
 *   127.0.0.0/8      — loopback
 *   169.254.0.0/16   — link-local
 *   0.0.0.0/8        — "this network"
 *   100.64.0.0/10    — CGNAT (RFC 6598)
 */
function isPrivateIpv4(ip: string): boolean {
  return /^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.)/.test(
    ip
  );
}

export async function runDnsChecks(
  auditId: string,
  website: Website,
  env: SeoEnvironment = "live"
): Promise<IssueInput[]> {
  const out: IssueInput[] = [];

  let hostname: string;
  try {
    hostname = new URL(website.base_url).hostname.toLowerCase();
  } catch {
    // Can't parse the base URL — nothing meaningful to check.
    return out;
  }

  const apex = hostname.startsWith("www.") ? hostname.slice(4) : hostname;
  const www = hostname.startsWith("www.") ? hostname : `www.${apex}`;

  // ─── 1. A record on apex ────────────────────────────────────────────────
  try {
    const addrs = await withTimeout(dns.resolve4(apex));
    const publicAddrs = addrs.filter((a) => !isPrivateIpv4(a));
    if (publicAddrs.length === 0) {
      out.push(
        makeIssue(
          auditId,
          website.id,
          {
            route_id: null,
            category: "DNS",
            rule: "dns-a-record",
            severity: "fail",
            title: addrs.length
              ? `${apex} resolves only to private/reserved IPs`
              : `${apex} has no A records`,
            detail: addrs.join(", ") || null,
            metadata: {
              current_value: addrs.length
                ? `Private/reserved IPs: ${addrs.join(", ")}`
                : "(no A records returned)",
              expected_value: "≥1 public IPv4 A record",
              location: apex,
            },
          },
          env
        )
      );
    } else {
      out.push(
        makeIssue(
          auditId,
          website.id,
          {
            route_id: null,
            category: "DNS",
            rule: "dns-a-record",
            severity: "pass",
            title: `${apex} resolves to ${publicAddrs.length} A record(s)`,
            detail: publicAddrs.slice(0, 4).join(", "),
            metadata: {
              current_value: publicAddrs.join(", "),
              location: apex,
            },
          },
          env
        )
      );
    }
  } catch (e: any) {
    const msg = e?.code ?? e?.message ?? "unknown error";
    out.push(
      makeIssue(
        auditId,
        website.id,
        {
          route_id: null,
          category: "DNS",
          rule: "dns-a-record",
          severity: "fail",
          title: `A-record lookup failed for ${apex}`,
          detail: String(msg),
          metadata: {
            current_value: `dns.resolve4("${apex}") → ${msg}`,
            location: apex,
          },
        },
        env
      )
    );
  }

  // ─── 2. CNAME or A on www ───────────────────────────────────────────────
  // Many CDN-fronted sites use a CNAME from www → cdn.provider; some use an
  // ALIAS / A record directly. Pass if either resolves.
  try {
    let cnames: string[] = [];
    let wwwA: string[] = [];
    try {
      cnames = await withTimeout(dns.resolveCname(www));
    } catch {
      /* no CNAME — try A */
    }
    if (cnames.length === 0) {
      try {
        wwwA = await withTimeout(dns.resolve4(www));
      } catch {
        /* no A either */
      }
    }
    if (cnames.length > 0) {
      out.push(
        makeIssue(
          auditId,
          website.id,
          {
            route_id: null,
            category: "DNS",
            rule: "dns-cname",
            severity: "pass",
            title: `${www} → CNAME ${cnames[0]}`,
            detail: cnames.join(", "),
            metadata: {
              current_value: `CNAME: ${cnames.join(", ")}`,
              location: www,
            },
          },
          env
        )
      );
    } else if (wwwA.length > 0) {
      out.push(
        makeIssue(
          auditId,
          website.id,
          {
            route_id: null,
            category: "DNS",
            rule: "dns-cname",
            severity: "pass",
            title: `${www} → A record(s)`,
            detail: wwwA.slice(0, 4).join(", "),
            metadata: {
              current_value: `A: ${wwwA.join(", ")}`,
              location: www,
            },
          },
          env
        )
      );
    } else {
      out.push(
        makeIssue(
          auditId,
          website.id,
          {
            route_id: null,
            category: "DNS",
            rule: "dns-cname",
            severity: "fail",
            title: `${www} has no CNAME or A record`,
            detail: null,
            metadata: {
              current_value: `dns.resolveCname and dns.resolve4 both returned nothing for ${www}`,
              expected_value: "CNAME (typical for CDNs) or A record for the www subdomain",
              location: www,
            },
          },
          env
        )
      );
    }
  } catch (e: any) {
    out.push(
      makeIssue(
        auditId,
        website.id,
        {
          route_id: null,
          category: "DNS",
          rule: "dns-cname",
          severity: "warn",
          title: `www DNS lookup failed`,
          detail: e?.message ?? "unknown error",
          metadata: {
            current_value: e?.message ?? "unknown error",
            location: www,
          },
        },
        env
      )
    );
  }

  // ─── 3. MX records on apex ──────────────────────────────────────────────
  try {
    const mx = await withTimeout(dns.resolveMx(apex));
    if (mx.length === 0) {
      out.push(
        makeIssue(
          auditId,
          website.id,
          {
            route_id: null,
            category: "DNS",
            rule: "dns-mx-records",
            severity: "fail",
            title: `No MX records for ${apex}`,
            detail: null,
            metadata: {
              current_value: "(no MX records)",
              expected_value: "≥1 MX record pointing to the florist's mail provider",
              location: apex,
            },
          },
          env
        )
      );
    } else {
      const sorted = [...mx].sort((a, b) => a.priority - b.priority);
      const primary = sorted[0];
      const summary = sorted
        .slice(0, 5)
        .map((r) => `${r.priority} ${r.exchange}`)
        .join(", ");
      out.push(
        makeIssue(
          auditId,
          website.id,
          {
            route_id: null,
            category: "DNS",
            rule: "dns-mx-records",
            severity: "pass",
            title: `${mx.length} MX record(s) — primary: ${primary.exchange}`,
            detail: summary,
            metadata: {
              current_value: summary,
              location: apex,
            },
          },
          env
        )
      );
    }
  } catch (e: any) {
    const code = e?.code ?? "";
    // ENODATA (no MX returned but domain exists) is the same as "missing MX".
    const title =
      code === "ENODATA"
        ? `No MX records for ${apex}`
        : `MX lookup failed for ${apex}`;
    out.push(
      makeIssue(
        auditId,
        website.id,
        {
          route_id: null,
          category: "DNS",
          rule: "dns-mx-records",
          severity: "fail",
          title,
          detail: String(code || e?.message || "unknown error"),
          metadata: {
            current_value: `dns.resolveMx("${apex}") → ${code || e?.message || "unknown"}`,
            expected_value: "≥1 MX record pointing to the florist's mail provider",
            location: apex,
          },
        },
        env
      )
    );
  }

  // ─── 4. SPF on apex ─────────────────────────────────────────────────────
  // SPF is a TXT record at the apex that starts with "v=spf1".
  try {
    const txts = await withTimeout(dns.resolveTxt(apex));
    // dns.resolveTxt returns string[][] — each record is an array of
    // chunks that must be concatenated.
    const flat = txts.map((chunks) => chunks.join(""));
    const spf = flat.find((t) => /^v=spf1\b/i.test(t));
    if (!spf) {
      out.push(
        makeIssue(
          auditId,
          website.id,
          {
            route_id: null,
            category: "DNS",
            rule: "dns-spf",
            severity: "warn",
            title: `No SPF record for ${apex}`,
            detail: null,
            metadata: {
              current_value: flat.length
                ? `TXT records present (${flat.length}) but none start with v=spf1`
                : "(no TXT records)",
              expected_value: 'TXT record starting with "v=spf1"',
              location: apex,
            },
          },
          env
        )
      );
    } else {
      out.push(
        makeIssue(
          auditId,
          website.id,
          {
            route_id: null,
            category: "DNS",
            rule: "dns-spf",
            severity: "pass",
            title: `SPF record present on ${apex}`,
            detail: spf.length > 120 ? spf.slice(0, 119) + "…" : spf,
            metadata: {
              current_value: spf,
              location: apex,
            },
          },
          env
        )
      );
    }
  } catch (e: any) {
    const code = e?.code ?? "";
    out.push(
      makeIssue(
        auditId,
        website.id,
        {
          route_id: null,
          category: "DNS",
          rule: "dns-spf",
          severity: "warn",
          title:
            code === "ENODATA"
              ? `No TXT records for ${apex}`
              : `TXT lookup failed for ${apex}`,
          detail: String(code || e?.message || "unknown error"),
          metadata: {
            current_value: `dns.resolveTxt("${apex}") → ${code || e?.message || "unknown"}`,
            location: apex,
          },
        },
        env
      )
    );
  }

  // ─── 5. DMARC at _dmarc.{apex} ──────────────────────────────────────────
  const dmarcHost = `_dmarc.${apex}`;
  try {
    const txts = await withTimeout(dns.resolveTxt(dmarcHost));
    const flat = txts.map((chunks) => chunks.join(""));
    const dmarc = flat.find((t) => /^v=DMARC1\b/i.test(t));
    if (!dmarc) {
      out.push(
        makeIssue(
          auditId,
          website.id,
          {
            route_id: null,
            category: "DNS",
            rule: "dns-dmarc",
            severity: "warn",
            title: `No DMARC record at ${dmarcHost}`,
            detail: null,
            metadata: {
              current_value: flat.length
                ? `TXT records at ${dmarcHost} but none start with v=DMARC1`
                : `(no TXT records at ${dmarcHost})`,
              expected_value:
                'TXT record at _dmarc.{apex} starting with "v=DMARC1"',
              location: dmarcHost,
            },
          },
          env
        )
      );
    } else {
      out.push(
        makeIssue(
          auditId,
          website.id,
          {
            route_id: null,
            category: "DNS",
            rule: "dns-dmarc",
            severity: "pass",
            title: `DMARC record present`,
            detail: dmarc.length > 120 ? dmarc.slice(0, 119) + "…" : dmarc,
            metadata: {
              current_value: dmarc,
              location: dmarcHost,
            },
          },
          env
        )
      );
    }
  } catch (e: any) {
    // Most often ENOTFOUND / ENODATA meaning DMARC not configured.
    const code = e?.code ?? "";
    out.push(
      makeIssue(
        auditId,
        website.id,
        {
          route_id: null,
          category: "DNS",
          rule: "dns-dmarc",
          severity: "warn",
          title: `No DMARC record at ${dmarcHost}`,
          detail: String(code || e?.message || "unknown error"),
          metadata: {
            current_value: `dns.resolveTxt("${dmarcHost}") → ${code || e?.message || "unknown"}`,
            expected_value:
              'TXT record at _dmarc.{apex} starting with "v=DMARC1"',
            location: dmarcHost,
          },
        },
        env
      )
    );
  }

  return out;
}
