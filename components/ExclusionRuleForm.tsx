"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { HanaLoader } from "@/components/HanaLoader";

/**
 * Add-exclusion-rule form. Lives at the top of /dashboard/exclusion-list.
 *
 * Pattern accepts SQL LIKE syntax (`%` for any chars, `_` for one). A
 * scope dropdown lets the user pin the rule to a specific site, or
 * leave it global (the default) so it applies to every sitemap sync.
 */
export function ExclusionRuleForm({
  websites,
}: {
  websites: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [pattern, setPattern] = useState("");
  const [description, setDescription] = useState("");
  const [websiteId, setWebsiteId] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setOk(null);
    if (!pattern.trim()) {
      setErr("Pattern is required.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/exclusion-rules", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          pattern: pattern.trim(),
          description: description.trim() || null,
          website_id: websiteId || null,
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Create failed");
      setOk("Rule added.");
      setPattern("");
      setDescription("");
      setWebsiteId("");
      router.refresh();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={submit}
      className="card p-4 space-y-3"
      aria-label="Add exclusion rule"
    >
      <div className="text-sm font-medium">Add an exclusion rule</div>
      <div className="grid gap-3 md:grid-cols-[1fr_1fr_220px]">
        <label className="space-y-1">
          <span className="text-xs text-[color:var(--muted)]">Pattern (LIKE syntax)</span>
          <input
            type="text"
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            placeholder="%//%  or  %florist-/%"
            className="w-full rounded-md border bg-transparent px-2 py-1.5 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-brand-600/40"
            disabled={busy}
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs text-[color:var(--muted)]">
            Description (optional)
          </span>
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Why does this rule exist?"
            className="w-full rounded-md border bg-transparent px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-600/40"
            disabled={busy}
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs text-[color:var(--muted)]">Scope</span>
          <select
            value={websiteId}
            onChange={(e) => setWebsiteId(e.target.value)}
            className="w-full rounded-md border bg-transparent px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-600/40"
            disabled={busy}
          >
            <option value="">All sites (global)</option>
            {websites.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-md border bg-brand-600 text-white px-3 py-1.5 text-sm hover:bg-brand-700 disabled:opacity-60"
        >
          {busy ? <HanaLoader size={14} /> : <Plus size={14} />}
          {busy ? "Adding…" : "Add rule"}
        </button>
        <p className="text-xs text-[color:var(--muted)]">
          Tip: <code className="font-mono">%</code> matches any characters,{" "}
          <code className="font-mono">_</code> matches one. Pattern is tested
          against the route path (e.g. <code className="font-mono">/categories//13673</code>).
        </p>
      </div>
      {err && (
        <div className="rounded-md border border-down/30 bg-down/5 p-2 text-xs text-down">
          {err}
        </div>
      )}
      {ok && (
        <div className="rounded-md border border-up/30 bg-up/5 p-2 text-xs text-up">
          {ok}
        </div>
      )}
    </form>
  );
}
