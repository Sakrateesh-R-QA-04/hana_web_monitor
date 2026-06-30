"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Pause, Play, Trash2 } from "lucide-react";

export function RouteActions({
  id,
  isActive,
}: {
  id: string;
  isActive: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function toggle() {
    setBusy(true);
    await fetch(`/api/routes/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ is_active: !isActive }),
    });
    setBusy(false);
    router.refresh();
  }

  async function remove() {
    if (!confirm("Remove this route and all its logs?")) return;
    setBusy(true);
    await fetch(`/api/routes/${id}`, { method: "DELETE" });
    setBusy(false);
    router.refresh();
  }

  return (
    <div className="flex items-center gap-1 justify-end">
      <button
        disabled={busy}
        onClick={toggle}
        aria-label={isActive ? "Pause" : "Resume"}
        className="h-7 w-7 grid place-items-center rounded-md border hover:bg-[color:var(--bg)] disabled:opacity-60"
      >
        {isActive ? <Pause size={12} /> : <Play size={12} />}
      </button>
      <button
        disabled={busy}
        onClick={remove}
        aria-label="Delete route"
        className="h-7 w-7 grid place-items-center rounded-md border hover:bg-down/10 hover:text-down disabled:opacity-60"
      >
        <Trash2 size={12} />
      </button>
    </div>
  );
}
