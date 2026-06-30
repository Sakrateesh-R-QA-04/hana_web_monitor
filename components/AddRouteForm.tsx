"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Plus } from "lucide-react";
import { HanaLoader } from "@/components/HanaLoader";

export function AddRouteForm({ websiteId }: { websiteId: string }) {
  const router = useRouter();
  const [path, setPath] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/websites/${websiteId}/routes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? "Failed to add route");
      }
      setPath("");
      router.refresh();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex items-center gap-2">
      <input
        required
        value={path}
        onChange={(e) => setPath(e.target.value)}
        placeholder="/api/health"
        className="flex-1 min-w-[200px] rounded-md border bg-transparent px-3 py-1.5 text-sm"
      />
      <button
        disabled={busy}
        className="inline-flex items-center gap-1 rounded-md border px-3 py-1.5 text-sm hover:bg-[color:var(--bg)] disabled:opacity-60"
      >
        {busy ? <HanaLoader size={14} /> : <Plus size={14} />}
        {busy ? "Adding…" : "Add route"}
      </button>
      {err && <span className="text-xs text-down">{err}</span>}
    </form>
  );
}
