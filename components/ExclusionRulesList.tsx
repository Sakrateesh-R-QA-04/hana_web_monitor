"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { format } from "date-fns";
import type { ExclusionRuleListItem } from "@/services/exclusionRules";

export function ExclusionRulesList({
  rules,
}: {
  rules: ExclusionRuleListItem[];
}) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function remove(id: number) {
    setBusyId(id);
    setErr(null);
    try {
      const res = await fetch(`/api/exclusion-rules/${id}`, {
        method: "DELETE",
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Delete failed");
      router.refresh();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="card overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-xs text-[color:var(--muted)]">
          <tr className="text-left">
            <th className="px-3 py-2 font-medium">Pattern</th>
            <th className="px-3 py-2 font-medium">Description</th>
            <th className="px-3 py-2 font-medium">Scope</th>
            <th className="px-3 py-2 font-medium">Created</th>
            <th className="px-3 py-2 font-medium text-right">Matched</th>
            <th className="px-3 py-2 font-medium text-right">Actions</th>
          </tr>
        </thead>
        <tbody>
          {rules.map((r) => (
            <tr key={r.id} className="border-t">
              <td className="px-3 py-2 font-mono text-xs">{r.pattern}</td>
              <td className="px-3 py-2 text-[color:var(--muted)]">
                {r.description ?? "—"}
              </td>
              <td className="px-3 py-2">
                {r.website_name ? (
                  <span className="rounded-full border px-2 py-0.5 text-xs">
                    {r.website_name}
                  </span>
                ) : (
                  <span className="text-[color:var(--muted)] text-xs">
                    Global
                  </span>
                )}
              </td>
              <td className="px-3 py-2 text-xs text-[color:var(--muted)] whitespace-nowrap">
                {format(new Date(r.created_at), "MMM d, HH:mm")}
                {r.created_by ? (
                  <>
                    {" · "}
                    {r.created_by}
                  </>
                ) : null}
              </td>
              <td className="px-3 py-2 text-right tabular-nums">
                {Number(r.match_count)}
              </td>
              <td className="px-3 py-2 text-right">
                <button
                  type="button"
                  onClick={() => remove(r.id)}
                  disabled={busyId === r.id}
                  aria-label="Delete rule"
                  title="Delete rule"
                  className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs hover:bg-down/10 hover:text-down hover:border-down/30 disabled:opacity-60"
                >
                  <Trash2 size={12} />
                  {busyId === r.id ? "…" : "Delete"}
                </button>
              </td>
            </tr>
          ))}
          {rules.length === 0 && (
            <tr>
              <td
                colSpan={6}
                className="px-3 py-8 text-center text-[color:var(--muted)] text-sm"
              >
                No rules yet. Add one above to start filtering URLs from
                sitemap syncs.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {err && (
        <div className="border-t border-down/30 bg-down/5 px-3 py-2 text-xs text-down">
          {err}
        </div>
      )}
    </div>
  );
}
