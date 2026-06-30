-- Slack notifications for long-running incidents.
--
-- Two additions:
--   1. `alerts.slack_notified_at` — timestamp the row was sent to Slack.
--      The notifier only picks up DOWN alerts where this is null AND
--      the alert is older than the threshold AND the route is still down,
--      so we never double-notify and we never notify after a recovery.
--   2. `websites.slack_webhook_url` — optional per-site webhook URL.
--      Lets the team route different sites to different Slack channels
--      (e.g. dev vs production, customer A vs B). Falls back to the
--      global SLACK_WEBHOOK_URL env var when null.

alter table public.alerts
  add column if not exists slack_notified_at timestamptz;

comment on column public.alerts.slack_notified_at is
  'When this DOWN alert was forwarded to Slack. Null means never sent. Used to deduplicate the long-down notifier.';

-- Index used by the long-down notifier query — finds open unnotified DOWN
-- alerts in O(log n) instead of scanning the whole alerts table.
create index if not exists alerts_pending_slack_idx
  on public.alerts (created_at)
  where type = 'DOWN' and slack_notified_at is null;

alter table public.websites
  add column if not exists slack_webhook_url text;

comment on column public.websites.slack_webhook_url is
  'Optional per-website Slack incoming-webhook URL. When null, the global SLACK_WEBHOOK_URL env var is used. When both are null, Slack notifications are disabled for this site.';

notify pgrst, 'reload schema';
