import { Globe } from "lucide-react";
import { AddWebsiteForm } from "@/components/AddWebsiteForm";
import { BulkImportWebsitesModal } from "@/components/BulkImportWebsitesModal";
import { WebsitesTable, type WebsitesTableRow } from "@/components/WebsitesTable";
import { listWebsites, getWebsiteStats } from "@/services/websites";
import { getLatestCheckByWebsite } from "@/services/dashboardData";

export const dynamic = "force-dynamic";

export default async function WebsitesPage() {
  // Backend-aware aggregate — single query against either Postgres
  // (`latest_check_by_website` RPC) or MSSQL (per-site GROUP BY MAX).
  // Avoids streaming the entire `routes` table back to compute the
  // most-recent-check-per-site map.
  const [websites, stats, latestChecks] = await Promise.all([
    listWebsites(),
    getWebsiteStats(),
    getLatestCheckByWebsite(),
  ]);

  const lastCheckedByWebsite = new Map<string, string>();
  for (const row of latestChecks) {
    lastCheckedByWebsite.set(row.website_id, row.last_checked_at);
  }

  // Same sort as before — sites with DOWN routes float to the top, then
  // alphabetical. Done server-side so the search component just renders.
  const statsMap = new Map(stats.map((s) => [s.website_id, s]));
  const sortedWebsites = [...websites].sort((a, b) => {
    const da = Number(statsMap.get(a.id)?.routes_down ?? 0);
    const db = Number(statsMap.get(b.id)?.routes_down ?? 0);
    if ((db > 0 ? 1 : 0) !== (da > 0 ? 1 : 0))
      return (db > 0 ? 1 : 0) - (da > 0 ? 1 : 0);
    return a.name.localeCompare(b.name);
  });

  // Pre-shape rows for the client table component. All current
  // functionality (sort order, stats, last-checked, actions) is
  // preserved — the only addition is the search bar inside
  // <WebsitesTable />.
  const rows: WebsitesTableRow[] = sortedWebsites.map((w) => ({
    website: w,
    stats: statsMap.get(w.id),
    lastChecked: lastCheckedByWebsite.get(w.id),
  }));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-semibold inline-flex items-center gap-2">
            <Globe size={20} className="text-[color:var(--muted)]" />
            Websites
          </h1>
          <p className="text-sm text-[color:var(--muted)]">
            Each website tracks many routes discovered from its sitemap.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <BulkImportWebsitesModal />
          <AddWebsiteForm />
        </div>
      </div>

      <WebsitesTable rows={rows} />
    </div>
  );
}
