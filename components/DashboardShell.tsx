"use client";

import { useEffect, useState } from "react";
import { Sidebar } from "@/components/Sidebar";
import { AutoRefresh } from "@/components/AutoRefresh";
import { NavProgressBar } from "@/components/NavProgressBar";

const STORAGE_KEY = "hana-dashboard-sidebar-collapsed";

/**
 * Client wrapper for the dashboard layout. Owns the sidebar collapse
 * state (persisted to localStorage so it survives reloads) and hands a
 * `collapsed` flag down to the Sidebar so it can render the icon-only
 * variant when the user prefers more screen real estate for the main
 * content.
 *
 * The actual server-rendered children — including the auth-gated
 * MonitorHeartbeat banner — are passed in untouched and rendered inside
 * the main column.
 */
export function DashboardShell({
  email,
  children,
}: {
  email?: string | null;
  children: React.ReactNode;
}) {
  // We deliberately initialise to `false` for SSR (avoids hydration
  // mismatch from reading localStorage at render time) and hydrate from
  // storage in a useEffect right after mount.
  const [collapsed, setCollapsed] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(STORAGE_KEY);
      if (stored === "1") setCollapsed(true);
    } catch {
      /* localStorage unavailable — keep default */
    }
    setHydrated(true);
  }, []);

  function toggle() {
    setCollapsed((v) => {
      const next = !v;
      try {
        window.localStorage.setItem(STORAGE_KEY, next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  }

  // Use a CSS class on the outer grid so the column width animates
  // smoothly when the user toggles. The sidebar handles its own
  // internal label/icon swap.
  return (
    <div className="min-h-screen p-3 md:p-4">
      {/* Top-of-viewport progress bar — animates on every route change. */}
      <NavProgressBar />
      {/* Silent background refresh of server components every 60s. */}
      <AutoRefresh intervalMs={60_000} />
      <div
        className={`grid gap-3 transition-[grid-template-columns] duration-200 ease-out ${
          collapsed
            ? "md:grid-cols-[4rem_1fr]"
            : "md:grid-cols-[15rem_1fr]"
        }`}
        // Suppress hydration mismatch warning if the user first sees the
        // expanded layout, then it briefly snaps to collapsed once the
        // useEffect runs. The 200ms transition smooths it out so it
        // looks intentional.
        suppressHydrationWarning
      >
        <div className="md:sticky md:top-4 md:h-[calc(100vh-2rem)]">
          <Sidebar
            email={email}
            collapsed={hydrated && collapsed}
            onToggle={toggle}
          />
        </div>
        <main className="min-w-0 space-y-3">{children}</main>
      </div>
    </div>
  );
}
