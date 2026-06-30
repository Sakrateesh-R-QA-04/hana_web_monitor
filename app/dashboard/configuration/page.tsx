import { Settings } from "lucide-react";
import {
  getSetting,
  APP_SETTINGS_AVAILABLE,
} from "@/services/appSettings";
import { ConfigurationForm } from "@/components/ConfigurationForm";

export const dynamic = "force-dynamic";

/**
 * Global app-wide configuration. Currently exposes:
 *   • Slack incoming-webhook URL — the channel that receives the
 *     long-down notifier's report. Replaces the per-website override
 *     that used to live on the Edit Website modal.
 *
 * Future settings (downtime threshold, default alert email, etc.)
 * can live on this same page — just add a new ConfigurationForm
 * field + appSettings key.
 */
export default async function ConfigurationPage() {
  if (!APP_SETTINGS_AVAILABLE) {
    return (
      <div className="space-y-4">
        <Header />
        <div className="card p-6 text-sm">
          Configuration is only available when{" "}
          <code className="font-mono text-xs">USE_MSSQL=1</code>. Switch
          the backend and restart to enable the global settings store.
        </div>
      </div>
    );
  }

  const slackWebhookUrl = await getSetting("slack_webhook_url");

  return (
    <div className="space-y-4">
      <Header />
      <ConfigurationForm initialSlackWebhookUrl={slackWebhookUrl} />
    </div>
  );
}

function Header() {
  return (
    <div className="flex items-start justify-between flex-wrap gap-3">
      <div>
        <h1 className="text-2xl font-semibold inline-flex items-center gap-2">
          <Settings size={20} className="text-[color:var(--muted)]" />
          Configuration
        </h1>
        <p className="text-sm text-[color:var(--muted)]">
          Application-wide settings shared by every website. Changes
          take effect immediately — no restart required.
        </p>
      </div>
    </div>
  );
}
