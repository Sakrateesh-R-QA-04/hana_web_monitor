"use client";

import { useCallback, useEffect, useState } from "react";
import type { Website } from "@/types/database";

/**
 * Client-side hook for listing websites via /api/websites.
 * Dashboard pages fetch from the server directly; use this for client-only
 * widgets (e.g. a future realtime panel).
 */
export function useWebsites() {
  const [websites, setWebsites] = useState<Website[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/websites", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { websites: Website[] };
      setWebsites(body.websites);
      setError(null);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { websites, loading, error, refresh };
}
