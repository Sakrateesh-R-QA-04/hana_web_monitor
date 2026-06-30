"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { format } from "date-fns";
import { HanaLoader, HanaLoaderOverlay } from "@/components/HanaLoader";

export function SyncSitemapButton({ websiteId }: { websiteId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function onClick() {
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      const res = await fetch(`/api/websites/${websiteId}/sync`, {
        method: "POST",
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Sync failed");
      const stamp = body.lastSyncedAt
        ? format(new Date(body.lastSyncedAt), "HH:mm:ss")
        : "now";
      setMsg(
        `Discovered ${body.discovered} routes — ${body.inserted} new, ${body.skipped} already tracked · last sync ${stamp}`
      );
      router.refresh();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <button
        onClick={onClick}
        disabled={busy}
        className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm hover:bg-[color:var(--bg)] disabled:opacity-60"
      >
        {busy ? (
          <HanaLoader size={14} />
        ) : (
          <RefreshCw size={14} />
        )}
        {busy ? "Syncing…" : "Sync sitemap"}
      </button>
      {msg && <span className="text-xs text-up">{msg}</span>}
      {err && <span className="text-xs text-down">{err}</span>}
      <HanaLoaderOverlay show={busy} label="Syncing sitemap…" />
    </div>
  );
}
