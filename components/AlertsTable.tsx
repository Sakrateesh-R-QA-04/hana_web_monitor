"use client";

import { Fragment, useState } from "react";
import Link from "next/link";
import { format } from "date-fns";
import { ChevronDown, ChevronRight } from "lucide-react";

export type AlertRowData = {
  id: number;
  route_id: string;
  type: "DOWN" | "RECOVERED";
  message: string | null;
  email_sent: boolean;
  created_at: string;
};

export type AlertContext = {
  siteId: string | null;
  siteName: string | null;
  routePath: string | null;
  targetUrl: string | null;
  /** Matching monitoring_log, if any, that captures what went wrong. */
  observation?: {
    status_code: number | null;
    response_ms: number | null;
    error_message: string | null;
    checked_at: string;
  } | null;
};

const HTTP_STATUS_NAMES: Record<number, string> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  408: "Request Timeout",
  410: "Gone",
  429: "Too Many Requests",
  500: "Internal Server Error",
  501: "Not Implemented",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout",
  505: "HTTP Version Not Supported",
  521: "Web Server Is Down (Cloudflare)",
  522: "Connection Timed Out (Cloudflare)",
  523: "Origin Is Unreachable (Cloudflare)",
  524: "A Timeout Occurred (Cloudflare)",
};

/**
 * Turn a low-level error string from fetch/undici into a human-readable
 * probable cause. Covers the common cases we see in monitoring.
 */
function interpretError(msg: string | null | undefined): string | null {
  if (!msg) return null;
  const m = msg.toLowerCase();
  if (m.includes("timeout") || m.includes("timed out") || m.includes("aborted"))
    return "Request timed out — the server accepted the TCP connection but didn't send a response in time.";
  if (m.includes("enotfound") || m.includes("getaddrinfo"))
    return "DNS lookup failed — the domain could not be resolved. Check DNS records and domain registration.";
  if (m.includes("econnrefused"))
    return "Connection refused — the server actively rejected the TCP connection. The service is likely down or not listening on that port.";
  if (m.includes("econnreset"))
    return "Connection reset — the server dropped the connection mid-request. Often indicates a crash or restart loop.";
  if (m.includes("ehostunreach") || m.includes("enetunreach"))
    return "Host unreachable — no network route to the server. Check firewall / routing.";
  if (m.includes("cert") || m.includes("ssl") || m.includes("tls"))
    return "TLS / SSL error — the certificate is invalid, expired, or there's a handshake failure.";
  if (m.includes("self signed"))
    return "TLS / SSL error — the server is presenting a self-signed certificate that isn't trusted.";
  if (m.includes("socket hang up"))
    return "Socket hang up — the server closed the connection before sending a complete response.";
  if (m.includes("fetch failed"))
    return "Low-level fetch failure — the request could not complete. Usually a network, DNS, or TLS problem.";
  return null;
}

function describeHttp(code: number | null | undefined): string | null {
  if (!code) return null;
  const label = HTTP_STATUS_NAMES[code];
  if (label) return `${code} ${label}`;
  if (code >= 500) return `${code} Server Error`;
  if (code >= 400) return `${code} Client Error`;
  if (code >= 300) return `${code} Redirect`;
  return `${code}`;
}

function DetailField({
  label,
  value,
  mono = false,
  accent,
}: {
  label: string;
  value: React.ReactNode;
  mono?: boolean;
  accent?: "fail" | "pass" | "brand" | "muted";
}) {
  const accentClass =
    accent === "fail"
      ? "text-down"
      : accent === "pass"
        ? "text-up"
        : accent === "brand"
          ? "text-brand-600"
          : "text-[color:var(--muted)]";
  return (
    <div className="flex flex-col gap-0.5 py-1">
      <span
        className={`text-[10px] font-semibold uppercase tracking-wider ${accentClass}`}
      >
        {label}
      </span>
      <span
        className={`text-xs break-words whitespace-pre-wrap ${mono ? "font-mono" : ""}`}
      >
        {value}
      </span>
    </div>
  );
}

function AlertDetails({
  alert,
  ctx,
}: {
  alert: AlertRowData;
  ctx: AlertContext;
}) {
  const obs = ctx.observation ?? null;
  const httpLabel = describeHttp(obs?.status_code ?? null);
  const explanation = interpretError(obs?.error_message ?? alert.message);
  const isDown = alert.type === "DOWN";

  return (
    <div
      className={`px-6 py-3 border-l-2 ${
        isDown ? "border-down/60 bg-down/5" : "border-up/60 bg-up/5"
      } grid gap-2 md:grid-cols-2`}
    >
      {ctx.targetUrl && (
        <DetailField
          label="URL checked"
          value={
            <a
              href={ctx.targetUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-brand-600 hover:underline"
            >
              {ctx.targetUrl}
            </a>
          }
          mono
        />
      )}
      {obs && (
        <DetailField
          label="Observed at"
          value={format(new Date(obs.checked_at), "MMM d, yyyy 'at' HH:mm:ss")}
        />
      )}
      {httpLabel && (
        <DetailField
          label="HTTP status"
          value={httpLabel}
          accent={
            obs && obs.status_code && obs.status_code >= 500
              ? "fail"
              : obs && obs.status_code && obs.status_code >= 400
                ? "fail"
                : "muted"
          }
          mono
        />
      )}
      {obs?.response_ms != null && (
        <DetailField
          label="Response time"
          value={`${obs.response_ms} ms`}
          mono
        />
      )}
      {(obs?.error_message || alert.message) && (
        <DetailField
          label="Error reported"
          value={obs?.error_message ?? alert.message ?? ""}
          accent={isDown ? "fail" : "muted"}
          mono
        />
      )}
      {explanation && (
        <DetailField
          label="Probable cause"
          value={explanation}
          accent="brand"
        />
      )}
      {!isDown && (
        <DetailField
          label="Outcome"
          value="Route resumed responding with a 2xx/3xx status."
          accent="pass"
        />
      )}
      {!obs && isDown && (
        <DetailField
          label="Note"
          value="No monitoring_log row was found close to this alert — older alerts may fall outside the log retention window."
        />
      )}
    </div>
  );
}

export function AlertsTable({
  alerts,
  contextById,
}: {
  alerts: AlertRowData[];
  contextById: Record<number, AlertContext>;
}) {
  const [openIds, setOpenIds] = useState<Set<number>>(new Set());

  function toggle(id: number) {
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <table className="w-full text-sm">
      <thead className="text-xs text-[color:var(--muted)]">
        <tr className="text-left">
          <th className="px-3 py-2 font-medium w-8" />
          <th className="px-3 py-2 font-medium">Time</th>
          <th className="px-3 py-2 font-medium">Site</th>
          <th className="px-3 py-2 font-medium">Route</th>
          <th className="px-3 py-2 font-medium">Type</th>
          <th className="px-3 py-2 font-medium">What happened</th>
          <th className="px-3 py-2 font-medium">Email</th>
        </tr>
      </thead>
      <tbody>
        {alerts.map((a) => {
          const ctx = contextById[a.id] ?? {
            siteId: null,
            siteName: null,
            routePath: null,
            targetUrl: null,
            observation: null,
          };
          const isDown = a.type === "DOWN";
          const open = openIds.has(a.id);
          const expandable = Boolean(
            ctx.observation || a.message || ctx.targetUrl
          );
          const httpLabel = describeHttp(
            ctx.observation?.status_code ?? null
          );
          // Primary "what happened" summary line.
          const summary = isDown
            ? httpLabel && ctx.observation?.error_message
              ? `${httpLabel} — ${ctx.observation.error_message}`
              : (httpLabel ??
                ctx.observation?.error_message ??
                a.message ??
                "Route went down")
            : (a.message ?? "Route is responding again");

          return (
            <Fragment key={a.id}>
              <tr
                className={`border-t ${isDown ? "bg-down/5" : ""} ${
                  expandable
                    ? "cursor-pointer hover:bg-[color:var(--bg)]/60"
                    : ""
                }`}
                onClick={() => expandable && toggle(a.id)}
              >
                <td className="px-3 py-2 align-top">
                  {expandable ? (
                    open ? (
                      <ChevronDown
                        size={14}
                        className="text-[color:var(--muted)]"
                      />
                    ) : (
                      <ChevronRight
                        size={14}
                        className="text-[color:var(--muted)]"
                      />
                    )
                  ) : null}
                </td>
                <td className="px-3 py-2 whitespace-nowrap align-top">
                  {format(new Date(a.created_at), "MMM d, HH:mm:ss")}
                </td>
                <td className="px-3 py-2 align-top">
                  {ctx.siteId ? (
                    <Link
                      href={`/dashboard/websites/${ctx.siteId}`}
                      className="hover:underline"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {ctx.siteName}
                    </Link>
                  ) : (
                    "Unknown"
                  )}
                </td>
                <td className="px-3 py-2 font-mono text-xs align-top">
                  {ctx.routePath ?? "—"}
                </td>
                <td className="px-3 py-2 align-top">
                  <span
                    className={
                      isDown
                        ? "text-down font-medium"
                        : "text-up font-medium"
                    }
                  >
                    {a.type}
                  </span>
                </td>
                <td className="px-3 py-2 text-[color:var(--muted)] align-top break-all">
                  {summary}
                </td>
                <td className="px-3 py-2 align-top">
                  {a.email_sent ? "sent" : "—"}
                </td>
              </tr>
              {open && expandable && (
                <tr className="border-t">
                  <td colSpan={7} className="p-0">
                    <AlertDetails alert={a} ctx={ctx} />
                  </td>
                </tr>
              )}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}
