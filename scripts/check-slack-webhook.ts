/**
 * Verify the Slack webhook is configured and that the resolver returns
 * a usable URL. Helps narrow "why didn't Slack fire" diagnosis.
 */
import { config as loadDotenv } from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

for (const f of [".env.local", ".env"]) {
  const p = resolve(process.cwd(), f);
  if (existsSync(p)) loadDotenv({ path: p, override: false });
}

async function main() {
  const envUrl = process.env.SLACK_WEBHOOK_URL ?? null;
  console.log(`\n  env SLACK_WEBHOOK_URL: ${envUrl ? envUrl.slice(0, 50) + "…" : "(not set)"}`);

  const { getSlackWebhookUrl } = await import("../services/slack.js");
  const resolved = await getSlackWebhookUrl();
  console.log(
    `  getSlackWebhookUrl():  ${resolved ? resolved.slice(0, 50) + "…" : "(null — notifications disabled)"}`
  );
  if (!resolved) {
    console.log(
      "\n  → Notifications are disabled because no webhook URL is configured."
    );
    console.log(
      "    Set it via /dashboard/configuration (preferred) or via env."
    );
    process.exit(0);
  }

  console.log("\n  → Webhook resolved. Sending a test message to confirm it works…");
  try {
    const res = await fetch(resolved, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: "🧪 Hana Web Monitor — webhook test from check-slack-webhook.ts. If you see this, Slack delivery is healthy.",
      }),
    });
    console.log(`  status: ${res.status} ${res.statusText}`);
    if (!res.ok) {
      console.log(`  body: ${(await res.text()).slice(0, 200)}`);
    } else {
      console.log("  ✓ Test message delivered.");
    }
  } catch (e) {
    console.log(`  ✗ fetch threw: ${e instanceof Error ? e.message : e}`);
  }
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
