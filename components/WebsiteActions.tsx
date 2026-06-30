"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Pause, Play, Trash2 } from "lucide-react";
import type { Website } from "@/types/database";
import { EditWebsiteModal } from "@/components/EditWebsiteModal";

/**
 * Inline action cluster for a website row — Edit / Pause-Resume / Delete.
 *
 * Accepts either the full `Website` row (preferred, lets Edit prefill) or
 * the legacy `{ id, isActive }` minimal form. The minimal form is kept
 * for a few existing callers that don't have the full row handy; in that
 * mode the Edit button is hidden.
 */
type Props =
  | { website: Website }
  | { id: string; isActive: boolean };

export function WebsiteActions(props: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  // Normalise shape — pull id + active from whichever variant we got.
  const id = "website" in props ? props.website.id : props.id;
  const isActive =
    "website" in props ? props.website.is_active : props.isActive;
  const website = "website" in props ? props.website : null;

  async function toggle() {
    setBusy(true);
    try {
      const res = await fetch(`/api/websites/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ is_active: !isActive }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        // Surface the error inline so silent failures don't look like
        // the button "did nothing".
        alert(
          `Couldn't ${isActive ? "pause" : "resume"} monitoring: ${body.error ?? res.statusText}`
        );
        return;
      }
      router.refresh();
    } catch (e) {
      alert(`Network error: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!confirm("Delete this website and all its logs?")) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/websites/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        alert(`Couldn't delete website: ${body.error ?? res.statusText}`);
        return;
      }
      router.refresh();
    } catch (e) {
      alert(`Network error: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-1">
      {website && <EditWebsiteModal website={website} />}
      <button
        disabled={busy}
        onClick={toggle}
        aria-label={isActive ? "Pause monitoring" : "Resume monitoring"}
        title={isActive ? "Pause monitoring" : "Resume monitoring"}
        className="h-8 w-8 grid place-items-center rounded-md border hover:bg-[color:var(--bg)] disabled:opacity-60"
      >
        {isActive ? <Pause size={14} /> : <Play size={14} />}
      </button>
      <button
        disabled={busy}
        onClick={remove}
        aria-label="Delete website"
        title="Delete website"
        className="h-8 w-8 grid place-items-center rounded-md border hover:bg-down/10 hover:text-down disabled:opacity-60"
      >
        <Trash2 size={14} />
      </button>
    </div>
  );
}
