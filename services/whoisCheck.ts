/**
 * WHOIS lookup wrapper. Used by the SEO audit's "domain-transferred" rule
 * to verify a domain's registrar matches the expected one (e.g. when Hana
 * has taken over registration as part of the % SEO contract).
 *
 * Free, runs against the IANA WHOIS hierarchy via the npm `whois` package.
 * Each call hits whois.iana.org (or the TLD-specific server it points at)
 * — no API key, no rate limits we can't tolerate at our internal scale.
 *
 * Cached for 24h per domain since registrar changes are rare.
 */

// `whois` is pure JS but ships no @types — declare the slice we need.
declare module "whois" {
  export function lookup(
    domain: string,
    options: any,
    cb: (err: Error | null, data: string) => void
  ): void;
  export function lookup(
    domain: string,
    cb: (err: Error | null, data: string) => void
  ): void;
}

import * as whois from "whois";

export type WhoisInfo = {
  domain: string;
  registrar: string | null;
  registrantOrg: string | null;
  expiresIso: string | null;
  daysUntilExpiry: number | null;
  raw: string;
  error: string | null;
};

const TTL_MS = 24 * 60 * 60_000; // 24 hours
const TIMEOUT_MS = 8_000;
const cache = new Map<string, { info: WhoisInfo; checkedAt: number }>();

function pick(raw: string, ...keys: string[]): string | null {
  for (const k of keys) {
    const re = new RegExp(`^\\s*${k}\\s*:\\s*(.+)$`, "im");
    const m = raw.match(re);
    if (m && m[1].trim()) return m[1].trim();
  }
  return null;
}

function toIso(maybeDate: string | null): string | null {
  if (!maybeDate) return null;
  const d = new Date(maybeDate);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

function daysFromNow(iso: string | null): number | null {
  if (!iso) return null;
  return Math.round((new Date(iso).getTime() - Date.now()) / 86_400_000);
}

export async function getWhoisInfo(targetUrl: string): Promise<WhoisInfo | null> {
  let host: string;
  try {
    host = new URL(targetUrl).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }

  const cached = cache.get(host);
  if (cached && Date.now() - cached.checkedAt < TTL_MS) return cached.info;

  const raw = await new Promise<string>((resolve) => {
    let settled = false;
    const finalize = (s: string) => {
      if (settled) return;
      settled = true;
      resolve(s);
    };
    const timer = setTimeout(() => finalize(""), TIMEOUT_MS);
    try {
      whois.lookup(host, (err: Error | null, data: string) => {
        clearTimeout(timer);
        if (err) finalize("");
        else finalize(data ?? "");
      });
    } catch {
      clearTimeout(timer);
      finalize("");
    }
  });

  if (!raw) {
    const info: WhoisInfo = {
      domain: host,
      registrar: null,
      registrantOrg: null,
      expiresIso: null,
      daysUntilExpiry: null,
      raw: "",
      error: "WHOIS lookup failed or timed out",
    };
    cache.set(host, { info, checkedAt: Date.now() });
    return info;
  }

  const expiresRaw = pick(
    raw,
    "Registry Expiry Date",
    "Registrar Registration Expiration Date",
    "Expiration Date",
    "Expiry Date",
    "expires"
  );

  const info: WhoisInfo = {
    domain: host,
    registrar: pick(raw, "Registrar", "Sponsoring Registrar"),
    registrantOrg: pick(raw, "Registrant Organization", "Registrant Org"),
    expiresIso: toIso(expiresRaw),
    daysUntilExpiry: daysFromNow(toIso(expiresRaw)),
    raw,
    error: null,
  };
  cache.set(host, { info, checkedAt: Date.now() });
  return info;
}

/**
 * Heuristic check: does the WHOIS data indicate Hana ownership?
 * We accept either:
 *   - Registrant Organization contains "hana"
 *   - Registrar contains a Hana-known registrar name (override via env)
 */
export function isHanaOwned(info: WhoisInfo): boolean {
  const expected = (process.env.EXPECTED_REGISTRAR ?? "hana").toLowerCase();
  const reg = (info.registrar ?? "").toLowerCase();
  const org = (info.registrantOrg ?? "").toLowerCase();
  return reg.includes(expected) || org.includes(expected);
}
