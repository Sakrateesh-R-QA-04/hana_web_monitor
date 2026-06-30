import { Sparkles } from "lucide-react";
import { listSeoOverview } from "@/services/seoData";
import { SeoOverviewTable } from "@/components/SeoOverviewTable";

export const dynamic = "force-dynamic";

/**
 * Cross-site SEO leaderboard. Pulls the latest finished audit per
 * active website plus issue-severity counts, in one server-rendered
 * payload. Sortable client-side via SeoOverviewTable.
 *
 * The per-website detail page (/dashboard/websites/[id]/seo) is the
 * place to look at individual findings; this page is purely the
 * "which site needs attention?" overview.
 */
export default async function SeoPage() {
  const rows = await listSeoOverview();

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold inline-flex items-center gap-2">
          <Sparkles size={20} className="text-[color:var(--muted)]" />
          SEO
        </h1>
        <p className="text-sm text-[color:var(--muted)]">
          Latest SEO audit results across every active website. Worst
          scores surface first — click a row to drill into its full
          report. Issue counters are clickable shortcuts into the
          filtered audit view.
        </p>
      </div>

      <SeoOverviewTable rows={rows} />

      <p className="text-xs text-[color:var(--muted)]">
        Audits are run from the per-website SEO tab, or on a recurring
        cadence configured in <strong>Scheduler</strong>. Score color
        bands: <span className="text-up font-medium">90+ healthy</span>{" "}
        · <span className="text-warn font-medium">70–89 needs work</span>{" "}
        · <span className="text-down font-medium">&lt;70 critical</span>.
      </p>
    </div>
  );
}
