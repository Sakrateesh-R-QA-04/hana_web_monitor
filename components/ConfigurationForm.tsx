"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Send,
  Slack,
} from "lucide-react";

interface Props {
  initialSlackWebhookUrl: string | null;
}

type TestState =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "ok" }
  | { kind: "error"; msg: string };

type SaveState =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "ok" }
  | { kind: "error"; msg: string };

/**
 * Global-configuration editor. Currently only the Slack webhook URL,
 * but designed to grow — drop another `<SettingBlock />` below the
 * Slack one when a new setting lands.
 *
 * Save semantics:
 *   • "Save" persists whatever's in the input (or clears it when blank)
 *   • "Test ping" hits /api/configuration/slack-test with the CURRENT
 *     textbox value — so admins can verify before committing
 */
export function ConfigurationForm({ initialSlackWebhookUrl }: Props) {
  const router = useRouter();
  const [slackUrl, setSlackUrl] = useState(initialSlackWebhookUrl ?? "");
  const [originalUrl, setOriginalUrl] = useState(
    initialSlackWebhookUrl ?? ""
  );
  const [saveState, setSaveState] = useState<SaveState>({ kind: "idle" });
  const [testState, setTestState] = useState<TestState>({ kind: "idle" });

  const dirty = slackUrl.trim() !== originalUrl.trim();

  async function onSave() {
    setSaveState({ kind: "saving" });
    try {
      const res = await fetch("/api/configuration", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          slack_webhook_url: slackUrl.trim() || null,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!res.ok) {
        setSaveState({
          kind: "error",
          msg: body.error ?? `Save failed (${res.status})`,
        });
        return;
      }
      setOriginalUrl(slackUrl.trim());
      setSaveState({ kind: "ok" });
      // Refresh server components so the new value is reflected
      // anywhere else the page might display it.
      router.refresh();
      // Auto-clear the "Saved" indicator after a moment.
      setTimeout(() => setSaveState({ kind: "idle" }), 2000);
    } catch (e) {
      setSaveState({
        kind: "error",
        msg: `Network error: ${(e as Error).message}`,
      });
    }
  }

  async function onTest() {
    setTestState({ kind: "sending" });
    try {
      const res = await fetch("/api/configuration/slack-test", {
        method: "POST",
        headers: { "content-type": "application/json" },
        // Use the textbox value, not the saved value — lets users
        // verify a URL BEFORE committing.
        body: JSON.stringify({
          webhook_url: slackUrl.trim() || undefined,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!res.ok) {
        setTestState({
          kind: "error",
          msg: body.error ?? `Test failed (${res.status})`,
        });
        return;
      }
      setTestState({ kind: "ok" });
      setTimeout(() => setTestState({ kind: "idle" }), 4000);
    } catch (e) {
      setTestState({
        kind: "error",
        msg: `Network error: ${(e as Error).message}`,
      });
    }
  }

  return (
    <div className="card p-5">
      <div className="flex items-center gap-2 mb-1">
        <Slack size={16} className="text-[color:var(--muted)]" />
        <h2 className="text-lg font-semibold">Slack notifications</h2>
      </div>
      <p className="text-sm text-[color:var(--muted)]">
        Incoming-webhook URL for the long-down report. When any
        active route stays DOWN for 30+ minutes, the daemon posts a
        single aggregated PDF report to this channel. Leave blank to
        disable Slack notifications entirely (or fall back to the{" "}
        <code className="font-mono text-xs">SLACK_WEBHOOK_URL</code>{" "}
        env var if set).
      </p>

      <div className="mt-4 space-y-2">
        <label className="block">
          <span className="text-xs uppercase tracking-wider text-[color:var(--muted)] font-semibold">
            Webhook URL
          </span>
          <input
            type="url"
            value={slackUrl}
            onChange={(e) => setSlackUrl(e.target.value)}
            placeholder="https://hooks.slack.com/services/T00000/B00000/XXXXXXXX"
            className="mt-1 w-full rounded-md border bg-transparent px-3 py-2 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-brand-500/30"
            spellCheck={false}
            autoComplete="off"
          />
        </label>

        {/* Action row */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            onClick={onSave}
            disabled={!dirty || saveState.kind === "saving"}
            className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 text-white px-3 py-1.5 text-sm font-medium hover:bg-brand-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {saveState.kind === "saving" && (
              <Loader2 size={14} className="animate-spin" />
            )}
            {saveState.kind === "saving" ? "Saving…" : "Save"}
          </button>
          <button
            type="button"
            onClick={onTest}
            disabled={
              testState.kind === "sending" || slackUrl.trim().length === 0
            }
            title={
              slackUrl.trim().length === 0
                ? "Enter a webhook URL to test"
                : "Send a test ping to Slack with the URL in the textbox"
            }
            className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-[color:var(--bg)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {testState.kind === "sending" ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <Send size={14} />
            )}
            {testState.kind === "sending" ? "Sending…" : "Test ping"}
          </button>

          {/* Status indicators */}
          {saveState.kind === "ok" && (
            <span className="inline-flex items-center gap-1 text-xs text-up">
              <CheckCircle2 size={12} /> Saved
            </span>
          )}
          {saveState.kind === "error" && (
            <span className="inline-flex items-center gap-1 text-xs text-down">
              <AlertCircle size={12} /> {saveState.msg}
            </span>
          )}
          {testState.kind === "ok" && (
            <span className="inline-flex items-center gap-1 text-xs text-up">
              <CheckCircle2 size={12} /> Test ping delivered to Slack
            </span>
          )}
          {testState.kind === "error" && (
            <span className="inline-flex items-center gap-1 text-xs text-down">
              <AlertCircle size={12} /> {testState.msg}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
