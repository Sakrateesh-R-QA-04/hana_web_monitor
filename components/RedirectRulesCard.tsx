"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  CheckCircle2,
  CircleAlert,
  FileText,
  RefreshCw,
} from "lucide-react";
import { formatDistanceToNowStrict } from "date-fns";
import { HanaLoader } from "@/components/HanaLoader";
import type {
  RedirectRulePair,
  RulesCsvStatus,
} from "@/services/redirectRulesCsv";

/**
 * "Redirection logs" card on the website detail page. Shows:
 *   - rules.csv fetch status (last attempt, count, error if any)
 *   - a Sync rules.csv button
 *   - the loaded pairs as old → new
 *
 * Pure additive — no monitoring or alerting state is touched from here.
 */
export function RedirectRulesCard({
  websiteId,
  rules,
  status,
}: {
  websiteId: string;
  rules: RedirectRulePair[];
  status: RulesCsvStatus | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<
    | { kind: "ok"; text: string }
    | { kind: "err"; text: string }
    | null
  >(null);

  async function sync() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/websites/${websiteId}/sync-rules`, {
        method: "POST",
      });
      const body = await res.json();
      if (!res.ok && !body.ok) {
        setFeedback({
          kind: "err",
          text: body.error ?? `Sync failed (${body.status ?? "?"})`,
        });
      } else if (body.status === "not_found") {
        setFeedback({
          kind: "err",
          text: `No rules.csv found at ${body.url}`,
        });
      } else if (body.status === "error") {
        setFeedback({
          kind: "err",
          text: body.error ?? "Sync failed",
        });
      } else {
        setFeedback({
          kind: "ok",
          text: `Loaded ${body.ruleCount} rule${body.ruleCount === 1 ? "" : "s"} from ${body.url}`,
        });
        router.refresh();
      }
    } catch (e: any) {
      setFeedback({ kind: "err", text: e.message ?? "Sync failed" });
    } finally {
      setBusy(false);
    }
  }

  const lastAttempt = status?.last_attempted_at
    ? formatDistanceToNowStrict(new Date(status.last_attempted_at))
    : null;

  return (
    <div className="card p-3 text-sm">
      <div className="flex items-center gap-2">
        <FileText size={16} className="text-[color:var(--muted)]" />
        <span className="font-medium">Redirection logs</span>
        <span className="ml-auto text-xs text-[color:var(--muted)]">
          {status?.rule_count ?? 0} rule
          {status?.rule_count === 1 ? "" : "s"} loaded
        </span>
      </div>

      <div className="mt-1 text-xs text-[color:var(--muted)] flex items-center gap-1.5 flex-wrap">
        {status?.last_status === "ok" ? (
          <CheckCircle2 size={12} className="text-up" />
        ) : status?.last_status === "not_found" ? (
          <CircleAlert size={12} className="text-[color:var(--muted)]" />
        ) : status?.last_status === "error" ? (
          <CircleAlert size={12} className="text-down" />
        ) : null}
        {status?.last_attempted_at ? (
          <span>
            Last attempt {lastAttempt} ago
            {status.last_status ? ` · ${status.last_status}` : ""}
          </span>
        ) : (
          <span>Never fetched</span>
        )}
        {status?.rules_csv_url ? (
          <>
            {" · "}
            <a
              href={status.rules_csv_url}
              target="_blank"
              rel="noreferrer"
              className="hover:underline break-all"
            >
              {status.rules_csv_url.replace(/^https?:\/\//, "")}
            </a>
          </>
        ) : null}
      </div>

      <div className="mt-2 flex items-center gap-2 flex-wrap">
        <button
          type="button"
          onClick={sync}
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs hover:bg-[color:var(--bg)] disabled:opacity-60"
        >
          {busy ? <HanaLoader size={12} /> : <RefreshCw size={12} />}
          {busy ? "Fetching…" : "Sync rules.csv"}
        </button>
        <span className="text-xs text-[color:var(--muted)]">
          Pulls from <code className="font-mono">/rules.csv</code> on the site.
          Replaces the loaded list each time.
        </span>
      </div>

      {feedback && (
        <div
          className={`mt-2 rounded-md border p-2 text-xs ${
            feedback.kind === "ok"
              ? "border-up/30 bg-up/5 text-up"
              : "border-down/30 bg-down/5 text-down"
          }`}
        >
          {feedback.text}
        </div>
      )}

      {status?.last_error ? (
        <div className="mt-2 rounded-md border border-down/30 bg-down/5 p-2 text-xs text-down">
          Last error: {status.last_error}
        </div>
      ) : null}

      {rules.length > 0 && (
        <div className="mt-3">
          <div className="mb-1 text-xs text-[color:var(--muted)] uppercase tracking-wide">
            Loaded rules
          </div>
          <ul className="space-y-1 text-xs font-mono max-h-72 overflow-y-auto pr-1">
            {rules.map((r, i) => (
              <li
                key={i}
                className="flex items-center gap-1.5 text-[color:var(--muted)]"
              >
                <span className="truncate max-w-[42%]" title={r.old_url}>
                  {r.old_url}
                </span>
                <ArrowRight size={10} className="shrink-0" />
                <span className="truncate" title={r.new_url}>
                  {r.new_url}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {rules.length === 0 && status?.last_status === "ok" ? (
        <div className="mt-2 text-xs text-[color:var(--muted)]">
          File exists but parsed 0 rules. Verify the CSV format —
          two-column <code className="font-mono">old_url,new_url</code> with an
          optional header.
        </div>
      ) : null}
    </div>
  );
}
