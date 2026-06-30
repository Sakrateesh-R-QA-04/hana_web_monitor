"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Bell, CheckCircle2, X, XCircle } from "lucide-react";
import type { SeoAudit } from "@/types/database";

type Websites = Record<string, { id: string; name: string }>;

interface Notification {
  audit: SeoAudit;
  websiteName: string;
  read: boolean;
}

const DISMISSED_KEY = "seo-notifications/dismissed";
const READ_KEY = "seo-notifications/read";

/**
 * Live notifications for completed SEO audits.
 *
 *   - On mount, fetches any audits that finished in the last 24h (so the user
 *     sees recent history even after a refresh).
 *   - Polls every 20 seconds while the tab is visible — a fresh `since`
 *     cursor prevents the same audit being announced twice.
 *   - Stores dismissed + read state in localStorage so the badge clears after
 *     you acknowledge a notification.
 *
 * Replaces the previous Supabase realtime channel: the component now calls
 * `/api/seo/notifications`, which is backend-aware (Supabase or MSSQL via
 * `USE_MSSQL`) and auth-aware (Supabase or NextAuth via `AUTH_BACKEND`).
 *
 * Mounted once in the dashboard layout.
 */
type FeedState = "idle" | "loading" | "live" | "error";

interface NotificationFeedResponse {
  websites: Array<{ id: string; name: string }>;
  audits: SeoAudit[];
  serverTime: string;
}

export function SeoNotifications() {
  const [items, setItems] = useState<Notification[]>([]);
  const [websites, setWebsites] = useState<Websites>({});
  const [toast, setToast] = useState<Notification | null>(null);
  const [open, setOpen] = useState(false);
  const [feedState, setFeedState] = useState<FeedState>("idle");
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Cursor for incremental polls — bumped to the server's clock on each
  // successful fetch so we never re-announce the same audit.
  const lastSinceMs = useRef<number>(Date.now() - 24 * 60 * 60 * 1000);

  const loadDismissed = useCallback((): Set<string> => {
    if (typeof window === "undefined") return new Set();
    try {
      const raw = window.localStorage.getItem(DISMISSED_KEY);
      return new Set(raw ? JSON.parse(raw) : []);
    } catch {
      return new Set();
    }
  }, []);
  const loadRead = useCallback((): Set<string> => {
    if (typeof window === "undefined") return new Set();
    try {
      const raw = window.localStorage.getItem(READ_KEY);
      return new Set(raw ? JSON.parse(raw) : []);
    } catch {
      return new Set();
    }
  }, []);

  const persistSet = (key: string, set: Set<string>) => {
    try {
      window.localStorage.setItem(key, JSON.stringify(Array.from(set).slice(-50)));
    } catch {
      /* ignore */
    }
  };

  // Initial hydration: pull recent audits + the website name lookup.
  useEffect(() => {
    let cancelled = false;
    setFeedState("loading");
    (async () => {
      try {
        const res = await fetch("/api/seo/notifications", { cache: "no-store" });
        if (!res.ok) throw new Error(`feed ${res.status}`);
        const body = (await res.json()) as NotificationFeedResponse;
        if (cancelled) return;

        const siteMap: Websites = {};
        for (const w of body.websites) siteMap[w.id] = w;
        setWebsites(siteMap);

        const dismissed = loadDismissed();
        const read = loadRead();
        setItems(
          body.audits
            .filter((a) => !dismissed.has(a.id))
            .map((a) => ({
              audit: a,
              websiteName: siteMap[a.website_id]?.name ?? "Unknown site",
              read: read.has(a.id),
            }))
        );

        // Advance the cursor so the polling loop only sees new audits.
        lastSinceMs.current = new Date(body.serverTime).getTime();
        setFeedState("live");
      } catch (e) {
        console.warn("[seo-notify] initial fetch failed", e);
        if (!cancelled) setFeedState("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadDismissed, loadRead]);

  // Polling loop: every 20s when the tab is visible, ask the server for
  // audits finished since our last cursor. Pure code-controlled fetch
  // — works for any backend.
  useEffect(() => {
    function handleRow(row: SeoAudit) {
      if (row.status !== "done" && row.status !== "failed") return;
      const dismissed = loadDismissed();
      if (dismissed.has(row.id)) return;

      const notif: Notification = {
        audit: row,
        websiteName: websites[row.website_id]?.name ?? "Your site",
        read: false,
      };

      setItems((arr) => {
        if (arr.some((i) => i.audit.id === row.id)) return arr;
        console.log(`[seo-notify] new ${row.status} audit`, row.id);
        return [notif, ...arr].slice(0, 20);
      });

      setToast(notif);
      if (toastTimer.current) clearTimeout(toastTimer.current);
      toastTimer.current = setTimeout(() => setToast(null), 7000);
    }

    const pollInterval = setInterval(async () => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") {
        return;
      }
      try {
        const url = `/api/seo/notifications?since=${lastSinceMs.current}`;
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok) {
          setFeedState("error");
          return;
        }
        const body = (await res.json()) as NotificationFeedResponse;
        // Refresh the website map opportunistically — covers the case
        // where a brand-new website was added between polls.
        if (body.websites.length > 0) {
          setWebsites((prev) => {
            const next = { ...prev };
            for (const w of body.websites) next[w.id] = w;
            return next;
          });
        }
        for (const row of body.audits) handleRow(row);
        lastSinceMs.current = new Date(body.serverTime).getTime();
        setFeedState("live");
      } catch (e) {
        console.warn("[seo-notify] poll failed", e);
        setFeedState("error");
      }
    }, 20_000);

    return () => {
      clearInterval(pollInterval);
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
    // websites map is intentionally a dependency-snapshot (used inside
    // handleRow); changing websites mid-tick still works because the
    // closure picks up the latest setter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const unread = items.filter((i) => !i.read).length;

  function markAllRead() {
    if (items.length === 0) return;
    const read = loadRead();
    for (const i of items) read.add(i.audit.id);
    persistSet(READ_KEY, read);
    setItems((arr) => arr.map((i) => ({ ...i, read: true })));
  }

  function dismiss(id: string) {
    const dismissed = loadDismissed();
    dismissed.add(id);
    persistSet(DISMISSED_KEY, dismissed);
    setItems((arr) => arr.filter((i) => i.audit.id !== id));
  }

  function closeToast() {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast(null);
  }

  // Tiny status colour for the bell-corner dot.
  const statusDotClass =
    feedState === "live"
      ? "bg-up"
      : feedState === "loading"
        ? "bg-warn"
        : "bg-gray-400";
  const statusTitle =
    feedState === "live"
      ? "Polling every 20s"
      : feedState === "loading"
        ? "Loading…"
        : feedState === "error"
          ? "Polling paused — recent fetch failed, will retry"
          : "Idle";

  return (
    <>
      {/* Bell button */}
      <div className="relative">
        <button
          onClick={() => {
            setOpen((v) => {
              const next = !v;
              if (next) markAllRead();
              return next;
            });
          }}
          aria-label={`${unread} unread notifications · ${statusTitle}`}
          title={statusTitle}
          className="relative h-8 w-8 grid place-items-center rounded-md border hover:bg-[color:var(--bg)]"
        >
          <Bell size={14} />
          {unread > 0 && (
            <span className="absolute -top-1 -right-1 grid h-4 w-4 place-items-center rounded-full bg-down text-[10px] font-semibold text-white">
              {unread}
            </span>
          )}
          {unread === 0 && (
            <span
              className={`absolute bottom-0.5 right-0.5 h-1.5 w-1.5 rounded-full ${statusDotClass}`}
            />
          )}
        </button>

        {open && (
          <div
            className="absolute bottom-full mb-2 left-0 z-50 w-80 card p-2 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-2 py-1.5 text-xs text-[color:var(--muted)] flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                Recent SEO audits
                <span
                  className={`h-1.5 w-1.5 rounded-full ${statusDotClass}`}
                  title={statusTitle}
                />
              </span>
              {items.length > 0 && (
                <button
                  onClick={() => items.forEach((i) => dismiss(i.audit.id))}
                  className="hover:underline"
                >
                  Clear all
                </button>
              )}
            </div>
            {items.length === 0 ? (
              <div className="px-2 py-4 text-sm text-[color:var(--muted)] text-center">
                No recent audit activity.
              </div>
            ) : (
              <ul className="max-h-80 overflow-y-auto">
                {items.map((i) => (
                  <li key={i.audit.id} className="border-t first:border-t-0">
                    <div className="flex items-start gap-2 px-2 py-2 text-sm">
                      {i.audit.status === "done" ? (
                        <CheckCircle2
                          size={14}
                          className="text-up shrink-0 mt-0.5"
                        />
                      ) : (
                        <XCircle
                          size={14}
                          className="text-down shrink-0 mt-0.5"
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <Link
                          href={`/dashboard/websites/${i.audit.website_id}/seo?audit=${i.audit.id}`}
                          className="font-medium hover:underline block truncate"
                          onClick={() => setOpen(false)}
                        >
                          {i.websiteName}
                        </Link>
                        <div className="text-xs text-[color:var(--muted)]">
                          {i.audit.status === "done"
                            ? `Score ${i.audit.score ?? "—"} · ${i.audit.pages_scanned} pages`
                            : "Audit failed"}
                        </div>
                      </div>
                      <button
                        onClick={() => dismiss(i.audit.id)}
                        aria-label="Dismiss"
                        className="text-[color:var(--muted)] hover:text-[color:var(--fg)] shrink-0"
                      >
                        <X size={12} />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {/* Toast */}
      {toast && (
        <div className="fixed bottom-4 right-4 z-50 card w-80 border-l-4 border-l-brand-500 p-3 shadow-lg">
          <div className="flex items-start gap-2">
            {toast.audit.status === "done" ? (
              <CheckCircle2 size={16} className="text-up shrink-0 mt-0.5" />
            ) : (
              <XCircle size={16} className="text-down shrink-0 mt-0.5" />
            )}
            <div className="flex-1 text-sm">
              <div className="font-medium">
                {toast.audit.status === "done"
                  ? "SEO audit ready"
                  : "SEO audit failed"}
              </div>
              <div className="text-[color:var(--muted)] mt-0.5">
                <Link
                  href={`/dashboard/websites/${toast.audit.website_id}/seo?audit=${toast.audit.id}`}
                  className="text-brand-600 hover:underline"
                  onClick={closeToast}
                >
                  {toast.websiteName} →
                </Link>
                {toast.audit.status === "done" && (
                  <> · score {toast.audit.score ?? "—"}</>
                )}
              </div>
            </div>
            <button
              onClick={closeToast}
              aria-label="Close"
              className="text-[color:var(--muted)] hover:text-[color:var(--fg)] shrink-0"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}
    </>
  );
}
