import { CalendarClock } from "lucide-react";
import { formatDistanceToNow, format } from "date-fns";
import {
  listScheduledJobs,
  SCHEDULER_AVAILABLE,
  type ScheduledJobRow,
} from "@/services/scheduler";
import { SchedulerJobControls } from "@/components/SchedulerJobControls";

export const dynamic = "force-dynamic";

const LABELS: Record<string, { title: string; help: string }> = {
  seo: {
    title: "SEO audits",
    help: "When enabled, the daemon runs an SEO audit for every active website on the chosen cadence and stores the report under the website's SEO tab. Each audit takes a few minutes per site.",
  },
  sitemap: {
    title: "Sitemap XML sync",
    help: "When enabled, fetches the sitemap.xml for every active website on the chosen cadence and reconciles the routes table — new pages get added, removed pages get deactivated. Bypasses per-site auto-sync settings; the scheduler is the cadence source of truth.",
  },
};

export default async function SchedulerPage() {
  if (!SCHEDULER_AVAILABLE) {
    return (
      <div className="space-y-4">
        <Header />
        <div className="card p-6 text-sm">
          The scheduler is only available when{" "}
          <code className="font-mono text-xs">USE_MSSQL=1</code>. Switch the
          backend (or stop the dev server, set the env var, and restart) to
          enable scheduled SEO audits.
        </div>
      </div>
    );
  }

  const jobs = await listScheduledJobs();

  return (
    <div className="space-y-4">
      <Header />

      {jobs.length === 0 ? (
        <div className="card p-6 text-sm text-[color:var(--muted)] text-center">
          No scheduled jobs configured yet. Apply{" "}
          <code className="font-mono text-xs">
            db/migrations/004_scheduled_jobs.sql
          </code>{" "}
          and reload.
        </div>
      ) : (
        <div className="space-y-3">
          {jobs.map((job) => (
            <JobCard key={job.job_name} job={job} />
          ))}
        </div>
      )}
    </div>
  );
}

function Header() {
  return (
    <div className="flex items-start justify-between flex-wrap gap-3">
      <div>
        <h1 className="text-2xl font-semibold inline-flex items-center gap-2">
          <CalendarClock size={20} className="text-[color:var(--muted)]" />
          Scheduler
        </h1>
        <p className="text-sm text-[color:var(--muted)]">
          Recurring background jobs. The daemon checks every 5 minutes for due
          schedules and dispatches them.
        </p>
      </div>
    </div>
  );
}

function JobCard({ job }: { job: ScheduledJobRow }) {
  const meta = LABELS[job.job_name] ?? {
    title: job.job_name,
    help: "",
  };

  return (
    <div className="card p-5">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold">{meta.title}</h2>
          <p className="text-sm text-[color:var(--muted)] mt-0.5">
            {meta.help}
          </p>
        </div>
        <SchedulerJobControls
          jobName={job.job_name}
          initialEnabled={job.enabled}
          initialIntervalMinutes={job.interval_minutes}
        />
      </div>

      {/* Status line — last run / next run / outcome. */}
      <div className="mt-4 grid sm:grid-cols-3 gap-3 text-sm">
        <Stat
          label="Last run"
          value={
            job.last_run_at
              ? `${formatDistanceToNow(new Date(job.last_run_at), { addSuffix: true })}`
              : "Never"
          }
          subtext={
            job.last_run_at
              ? format(new Date(job.last_run_at), "MMM d, yyyy HH:mm")
              : undefined
          }
        />
        <Stat
          label="Next run"
          value={
            job.enabled && job.next_run_at
              ? formatDistanceToNow(new Date(job.next_run_at), {
                  addSuffix: true,
                })
              : job.enabled
                ? "Pending first tick"
                : "Paused"
          }
          subtext={
            job.enabled && job.next_run_at
              ? format(new Date(job.next_run_at), "MMM d, yyyy HH:mm")
              : undefined
          }
        />
        <Stat
          label="Last outcome"
          value={
            job.last_status
              ? job.last_status.toUpperCase()
              : job.last_run_at
                ? "—"
                : "n/a"
          }
          subtext={job.last_summary ?? undefined}
          status={job.last_status}
        />
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  subtext,
  status,
}: {
  label: string;
  value: string;
  subtext?: string;
  status?: "ok" | "partial" | "failed" | null;
}) {
  const tone =
    status === "ok"
      ? "text-up"
      : status === "partial"
        ? "text-warn"
        : status === "failed"
          ? "text-down"
          : "";
  return (
    <div className="rounded-md border bg-[color:var(--bg)] p-3">
      <div className="text-[11px] uppercase tracking-wider text-[color:var(--muted)]">
        {label}
      </div>
      <div className={`mt-1 text-sm font-medium ${tone}`}>{value}</div>
      {subtext && (
        <div className="text-xs text-[color:var(--muted)] mt-0.5 truncate">
          {subtext}
        </div>
      )}
    </div>
  );
}
