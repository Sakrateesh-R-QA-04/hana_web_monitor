import { AlertTriangle } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { getMonitorHeartbeat } from "@/services/monitor";

/**
 * Dead-man indicator for the cron. Reads cron_heartbeats.last_seen_at
 * via the backend-aware monitor service.
 *
 * States:
 *   - last_seen_at within STALE_MS → render nothing (happy path)
 *   - last_seen_at older than STALE_MS → red warning banner
 *   - no heartbeat row OR never updated → amber "never run" banner
 */
const STALE_MS = 3 * 60_000; // 3 minutes — our minimum sweep cadence is 1 min.

export async function MonitorHeartbeat() {
  // Returns null on RLS error / missing table / read failure — we stay
  // silent rather than crash the page in those cases.
  const lastSeen = await getMonitorHeartbeat();

  if (!lastSeen) {
    return (
      <div className="card border-l-4 border-l-warn p-3 flex items-start gap-2 text-sm">
        <AlertTriangle size={16} className="text-warn shrink-0 mt-0.5" />
        <div>
          <div className="font-medium">Monitor hasn't run yet.</div>
          <div className="text-[color:var(--muted)]">
            Start the cron with <code className="font-mono text-xs">npm run cron</code> in a
            separate terminal, or confirm the Vercel Cron job is configured.
          </div>
        </div>
      </div>
    );
  }

  const ageMs = Date.now() - new Date(lastSeen).getTime();
  if (ageMs <= STALE_MS) return null;

  return (
    <div className="card border-l-4 border-l-down p-3 flex items-start gap-2 text-sm">
      <AlertTriangle size={16} className="text-down shrink-0 mt-0.5" />
      <div>
        <div className="font-medium text-down">
          Monitor hasn't run in {formatDistanceToNow(new Date(lastSeen))}.
        </div>
        <div className="text-[color:var(--muted)]">
          The cron process appears to have stopped. Check{" "}
          <code className="font-mono text-xs">npm run cron</code> or the Vercel Cron log.
          Incoming alerts will be delayed until it resumes.
        </div>
      </div>
    </div>
  );
}
