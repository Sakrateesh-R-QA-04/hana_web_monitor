import { Resend } from "resend";

type SendArgs = {
  to: string;
  subject: string;
  html: string;
};

/**
 * Sends transactional email via Resend.
 * Returns true on success, false on failure (logged). Never throws.
 */
export async function sendEmail({ to, subject, html }: SendArgs): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.ALERT_FROM_EMAIL;

  if (!apiKey || !from) {
    console.warn("[email] RESEND_API_KEY or ALERT_FROM_EMAIL not set — skipping send");
    return false;
  }

  try {
    const resend = new Resend(apiKey);
    const { error } = await resend.emails.send({ from, to, subject, html });
    if (error) {
      console.error("[email] send failed:", error);
      return false;
    }
    return true;
  } catch (e) {
    console.error("[email] exception:", e);
    return false;
  }
}

export function renderDownEmail(name: string, url: string, errorMessage?: string | null) {
  return `
    <div style="font-family: Inter, system-ui, sans-serif; padding: 24px; color: #111827;">
      <h2 style="color: #ef4444; margin: 0 0 8px;">🔴 ${name} is DOWN</h2>
      <p><strong>URL:</strong> <a href="${url}">${url}</a></p>
      ${errorMessage ? `<p><strong>Error:</strong> ${errorMessage}</p>` : ""}
      <p style="color:#6b7280">We'll notify you as soon as it recovers.</p>
    </div>
  `;
}

export function renderRecoveredEmail(name: string, url: string) {
  return `
    <div style="font-family: Inter, system-ui, sans-serif; padding: 24px; color: #111827;">
      <h2 style="color: #10b981; margin: 0 0 8px;">✅ ${name} is back UP</h2>
      <p><strong>URL:</strong> <a href="${url}">${url}</a></p>
      <p style="color:#6b7280">The site is responding normally again.</p>
    </div>
  `;
}
