import { format } from "date-fns";
import { Lock, ShieldAlert, ShieldCheck } from "lucide-react";
import type { SslInfo } from "@/services/sslCheck";

/**
 * Right-rail card showing SSL certificate status and (when available) the
 * domain registration window. Mirrors UptimeRobot's "Domain & SSL cert"
 * section but uses our existing card / color tokens.
 *
 * Domain expiry from WHOIS isn't trivial without an external API, so for
 * now we show only SSL. The card is structured so a future migration can
 * slot in a domain-expiry row beside the SSL row without rework.
 */
export function SslDomainCard({ ssl }: { ssl: SslInfo | null }) {
  // Heading
  const heading = (
    <div className="flex items-center gap-2 text-sm font-medium">
      <Lock size={14} /> Domain & SSL cert
    </div>
  );

  if (!ssl) {
    return (
      <div className="card p-3 space-y-2">
        {heading}
        <p className="text-xs text-[color:var(--muted)]">
          SSL info unavailable — site may be HTTP-only or temporarily
          unreachable.
        </p>
      </div>
    );
  }

  if (ssl.error && !ssl.validToIso) {
    return (
      <div className="card p-3 space-y-2">
        {heading}
        <p className="text-xs text-down">SSL check failed: {ssl.error}</p>
      </div>
    );
  }

  // Compute display state for SSL
  const days = ssl.daysUntilExpiry;
  const sslState =
    days == null
      ? "unknown"
      : days < 0
        ? "expired"
        : days < 14
          ? "expiring"
          : ssl.unauthorized
            ? "invalid"
            : "valid";

  const sslIcon =
    sslState === "valid"
      ? <ShieldCheck size={14} className="text-up" />
      : sslState === "expiring"
        ? <ShieldAlert size={14} className="text-warn" />
        : <ShieldAlert size={14} className="text-down" />;

  const sslLabel =
    sslState === "valid"
      ? "Valid"
      : sslState === "expiring"
        ? `Expiring soon (${days}d)`
        : sslState === "expired"
          ? "EXPIRED"
          : sslState === "invalid"
            ? "Cert chain invalid"
            : "Unknown";

  const sslLabelClass =
    sslState === "valid"
      ? "text-up"
      : sslState === "expiring"
        ? "text-warn"
        : "text-down";

  return (
    <div className="card p-3 space-y-3">
      {heading}

      {/* SSL row */}
      <div>
        <div className="text-xs text-[color:var(--muted)] mb-1">
          SSL certificate
        </div>
        <div className="flex items-center gap-1.5">
          {sslIcon}
          <span className={`text-sm font-medium ${sslLabelClass}`}>
            {sslLabel}
          </span>
        </div>
        {ssl.validToIso && (
          <div className="text-xs text-[color:var(--muted)] mt-1">
            Until{" "}
            <span className="font-medium text-[color:var(--fg)]">
              {format(new Date(ssl.validToIso), "MMM d, yyyy")}
            </span>
            {days != null && days >= 0 && ` · ${days} days`}
          </div>
        )}
        {ssl.issuer && (
          <div className="text-xs text-[color:var(--muted)] mt-0.5">
            Issued by {ssl.issuer}
          </div>
        )}
        {ssl.unauthorized && ssl.error && (
          <div className="text-xs text-down mt-1">{ssl.error}</div>
        )}
      </div>

      {/* Domain row — placeholder until WHOIS is wired up */}
      <div className="border-t pt-2">
        <div className="text-xs text-[color:var(--muted)] mb-1">
          Domain registration
        </div>
        <div className="text-xs text-[color:var(--muted)]">
          WHOIS not configured — domain expiry is checked at the registrar.
        </div>
      </div>
    </div>
  );
}
