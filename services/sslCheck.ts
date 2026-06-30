/**
 * Lightweight SSL certificate inspection. Connects to the host on port 443
 * via Node's built-in `tls` module and pulls the peer certificate's
 * validity dates + issuer.
 *
 * Results are cached in-process for 1 hour per hostname so the website
 * detail page doesn't spend 1-2s on a TLS handshake every render.
 *
 * Notes:
 *   - `rejectUnauthorized: false` so we can still report on expired or
 *     self-signed certs (otherwise the connect would throw).
 *   - 5s socket timeout — if the host isn't reachable we return null
 *     rather than blocking the page render.
 */
import * as tls from "node:tls";

export type SslInfo = {
  hostname: string;
  /** "valid_from"-style ISO date from the peer cert. */
  validFromIso: string | null;
  /** "valid_to"-style ISO date from the peer cert. */
  validToIso: string | null;
  /** Days until expiry (negative = already expired). */
  daysUntilExpiry: number | null;
  /** Issuer organization (e.g. "Let's Encrypt", "DigiCert Inc"). */
  issuer: string | null;
  /** Subject Common Name (e.g. "*.example.com"). */
  subjectCN: string | null;
  /** Set when the connection succeeded but the cert chain failed
   *  validation — useful to flag expired/self-signed certs in the UI. */
  unauthorized: boolean;
  /** Connection error if the inspection completely failed. */
  error: string | null;
};

const TTL_MS = 60 * 60_000; // 1 hour
const TIMEOUT_MS = 5_000;
const cache = new Map<string, { info: SslInfo; checkedAt: number }>();

/**
 * Convert OpenSSL's "Apr 27 12:00:00 2026 GMT" into ISO. Falls back to
 * raw string if Date can't parse it.
 */
function toIsoMaybe(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const d = new Date(raw);
  return isNaN(d.getTime()) ? raw : d.toISOString();
}

function daysFromNow(iso: string | null): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (isNaN(t)) return null;
  return Math.round((t - Date.now()) / 86_400_000);
}

export async function getSslInfo(targetUrl: string): Promise<SslInfo | null> {
  let host: string;
  try {
    const u = new URL(targetUrl);
    if (u.protocol !== "https:") return null; // SSL only meaningful for https
    host = u.hostname;
  } catch {
    return null;
  }

  const cached = cache.get(host);
  if (cached && Date.now() - cached.checkedAt < TTL_MS) return cached.info;

  const info: SslInfo = await new Promise<SslInfo>((resolve) => {
    let settled = false;
    const finalize = (result: SslInfo) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const socket = tls.connect(
      {
        host,
        port: 443,
        servername: host,
        rejectUnauthorized: false,
        timeout: TIMEOUT_MS,
      },
      () => {
        try {
          const cert = socket.getPeerCertificate();
          const unauthorized = !socket.authorized;
          socket.end();
          if (!cert || Object.keys(cert).length === 0) {
            finalize({
              hostname: host,
              validFromIso: null,
              validToIso: null,
              daysUntilExpiry: null,
              issuer: null,
              subjectCN: null,
              unauthorized,
              error: "Empty certificate",
            });
            return;
          }
          const validFromIso = toIsoMaybe((cert as any).valid_from);
          const validToIso = toIsoMaybe((cert as any).valid_to);
          finalize({
            hostname: host,
            validFromIso,
            validToIso,
            daysUntilExpiry: daysFromNow(validToIso),
            issuer:
              (cert as any).issuer?.O ??
              (cert as any).issuer?.CN ??
              null,
            subjectCN: (cert as any).subject?.CN ?? null,
            unauthorized,
            error: unauthorized
              ? socket.authorizationError?.toString() ?? null
              : null,
          });
        } catch (e: any) {
          socket.destroy();
          finalize({
            hostname: host,
            validFromIso: null,
            validToIso: null,
            daysUntilExpiry: null,
            issuer: null,
            subjectCN: null,
            unauthorized: false,
            error: e?.message ?? "Failed to read certificate",
          });
        }
      }
    );
    socket.setTimeout(TIMEOUT_MS, () => {
      socket.destroy();
      finalize({
        hostname: host,
        validFromIso: null,
        validToIso: null,
        daysUntilExpiry: null,
        issuer: null,
        subjectCN: null,
        unauthorized: false,
        error: "TLS connect timed out",
      });
    });
    socket.on("error", (err) => {
      finalize({
        hostname: host,
        validFromIso: null,
        validToIso: null,
        daysUntilExpiry: null,
        issuer: null,
        subjectCN: null,
        unauthorized: false,
        error: err?.message ?? "TLS connect failed",
      });
    });
  });

  cache.set(host, { info, checkedAt: Date.now() });
  return info;
}
