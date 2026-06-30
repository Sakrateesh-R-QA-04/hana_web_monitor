import { Filter } from "lucide-react";
import { formatDistanceToNowStrict } from "date-fns";
import { ExclusionRuleForm } from "@/components/ExclusionRuleForm";
import { ExclusionRulesList } from "@/components/ExclusionRulesList";
import {
  listRules,
  listRecentExclusions,
} from "@/services/exclusionRules";
import { listWebsites } from "@/services/websites";

export const dynamic = "force-dynamic";

export default async function ExclusionListPage() {
  const [rules, recent, websites] = await Promise.all([
    listRules(),
    listRecentExclusions(10),
    listWebsites(),
  ]);

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-semibold inline-flex items-center gap-2">
            <Filter size={20} className="text-[color:var(--muted)]" />
            Exclusion list
          </h1>
          <p className="text-sm text-[color:var(--muted)]">
            Patterns that filter URLs out of sitemap syncs before they enter
            the routes table. Useful for catching publisher CMS bugs (e.g.
            <code className="font-mono mx-1">%//%</code> for double-slashes).
          </p>
        </div>
      </div>

      <ExclusionRuleForm
        websites={websites.map((w) => ({ id: w.id, name: w.name }))}
      />

      <div>
        <h2 className="text-sm font-medium mb-2">Active rules</h2>
        <ExclusionRulesList rules={rules} />
      </div>

      <div>
        <h2 className="text-sm font-medium mb-2">
          Last 10 incidents excluded
        </h2>
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-xs text-[color:var(--muted)]">
              <tr className="text-left">
                <th className="px-3 py-2 font-medium">When</th>
                <th className="px-3 py-2 font-medium">Site</th>
                <th className="px-3 py-2 font-medium">Excluded URL</th>
                <th className="px-3 py-2 font-medium">Matched rule</th>
              </tr>
            </thead>
            <tbody>
              {recent.map((m) => (
                <tr key={m.id} className="border-t">
                  <td
                    className="px-3 py-2 text-xs text-[color:var(--muted)] whitespace-nowrap"
                    title={m.matched_at}
                  >
                    {formatDistanceToNowStrict(new Date(m.matched_at))} ago
                  </td>
                  <td className="px-3 py-2">{m.website_name}</td>
                  <td className="px-3 py-2 font-mono text-xs text-[color:var(--muted)] truncate max-w-[420px]">
                    {m.matched_url}
                  </td>
                  <td className="px-3 py-2 font-mono text-xs">{m.pattern}</td>
                </tr>
              ))}
              {recent.length === 0 && (
                <tr>
                  <td
                    colSpan={4}
                    className="px-3 py-8 text-center text-[color:var(--muted)] text-sm"
                  >
                    No exclusions recorded yet. Activity will appear here once
                    sitemap syncs start matching rules.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
