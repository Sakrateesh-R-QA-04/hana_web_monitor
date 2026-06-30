"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * Invisibly re-runs the current route's Server Components on an interval,
 * so cards/tables pick up fresh data without a full page reload.
 *
 * Behaviour:
 *   - Pauses automatically while the tab is hidden (no wasted requests).
 *   - Does an immediate refresh when the tab regains focus.
 *   - router.refresh() preserves scroll position, focus, and client state
 *     (filter inputs, open forms) because React diffs the new tree.
 */
export function AutoRefresh({ intervalMs = 60_000 }: { intervalMs?: number }) {
  const router = useRouter();

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;

    const start = () => {
      if (timer) return;
      timer = setInterval(() => {
        if (document.visibilityState === "visible") router.refresh();
      }, intervalMs);
    };

    const stop = () => {
      if (!timer) return;
      clearInterval(timer);
      timer = null;
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        router.refresh();
        start();
      } else {
        stop();
      }
    };

    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [router, intervalMs]);

  return null;
}
