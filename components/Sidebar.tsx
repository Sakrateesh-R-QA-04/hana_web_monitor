"use client";

import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import {
  Bell,
  CalendarClock,
  Filter,
  Globe,
  LayoutDashboard,
  ListOrdered,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Sparkles,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { ThemeToggle } from "./ThemeToggle";
import { SeoNotifications } from "./SeoNotifications";
import { NavItem } from "./NavItem";

const items = [
  { href: "/dashboard", label: "Overview", icon: LayoutDashboard },
  { href: "/dashboard/websites", label: "Websites", icon: Globe },
  { href: "/dashboard/seo", label: "SEO", icon: Sparkles },
  { href: "/dashboard/logs", label: "Logs", icon: ListOrdered },
  { href: "/dashboard/alerts", label: "Alerts", icon: Bell },
  { href: "/dashboard/scheduler", label: "Scheduler", icon: CalendarClock },
  { href: "/dashboard/exclusion-list", label: "Exclusion list", icon: Filter },
  { href: "/dashboard/configuration", label: "Configuration", icon: Settings },
];

/**
 * Sidebar with a collapsible mode. When `collapsed` is true:
 *   - Navigation items render as icon-only buttons with hover tooltips
 *     (handled by NavItem via the `collapsed` prop).
 *   - The brand wordmark hides; only the Hana logo remains.
 *   - The user email collapses to its first initial in a circle.
 *   - The footer action row stacks vertically.
 *
 * Collapse state lives in the parent (DashboardShell) and is persisted
 * to localStorage there.
 */
export function Sidebar({
  email,
  collapsed = false,
  onToggle,
}: {
  email?: string | null;
  collapsed?: boolean;
  onToggle?: () => void;
}) {
  const pathname = usePathname();
  const initial = (email ?? "?").trim().charAt(0).toUpperCase() || "?";

  return (
    <aside
      className={cn(
        "card h-full flex flex-col transition-[padding] duration-200",
        collapsed ? "p-2 items-center" : "p-3 w-full"
      )}
    >
      <Link
        href="/dashboard"
        className={cn(
          "flex items-center font-semibold leading-tight",
          collapsed ? "justify-center px-0 py-2" : "gap-2 px-2 py-2"
        )}
        aria-label="Dashboard"
      >
        <Image
          src="/hana-logo.webp"
          alt="Hana"
          width={28}
          height={28}
          className="shrink-0 rounded-sm"
          priority
        />
        {!collapsed && <span>Hana Web Monitor</span>}
      </Link>

      <nav
        className={cn(
          "mt-4 flex flex-col gap-1",
          collapsed ? "items-center w-full" : ""
        )}
      >
        {items.map(({ href, label, icon }) => {
          const active =
            href === "/dashboard"
              ? pathname === href
              : pathname.startsWith(href);
          return (
            <NavItem
              key={href}
              href={href}
              label={label}
              icon={icon}
              active={active}
              collapsed={collapsed}
            />
          );
        })}
      </nav>

      <div
        className={cn(
          "mt-auto pt-3 border-t flex",
          collapsed
            ? "flex-col items-center gap-1 w-full"
            : "flex-row items-center justify-between"
        )}
      >
        {/* User identity slot — full email expanded, initial circle when collapsed. */}
        {collapsed ? (
          <div
            className="h-8 w-8 grid place-items-center rounded-full bg-brand-500/10 text-brand-600 text-xs font-semibold"
            title={email ?? "signed in"}
          >
            {initial}
          </div>
        ) : (
          <div className="text-xs text-[color:var(--muted)] truncate pr-2">
            {email ?? "signed in"}
          </div>
        )}

        {/* Action row — notifications + theme + sign out. */}
        <div
          className={cn(
            "flex items-center",
            collapsed ? "flex-col gap-1" : "gap-1"
          )}
        >
          <SeoNotifications />
          <ThemeToggle />
          <form action="/auth/signout" method="post">
            <button
              aria-label="Sign out"
              title="Sign out"
              className="h-8 w-8 grid place-items-center rounded-md border hover:bg-[color:var(--bg)]"
              type="submit"
            >
              <LogOut size={16} />
            </button>
          </form>
        </div>
      </div>

      {/* Collapse toggle — separate footer row so it doesn't crowd the
          existing controls. Only renders when `onToggle` is provided. */}
      {onToggle && (
        <button
          type="button"
          onClick={onToggle}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          className={cn(
            "mt-2 grid place-items-center rounded-md border hover:bg-[color:var(--bg)] text-[color:var(--muted)] transition-colors",
            collapsed ? "h-8 w-8" : "h-8 w-full"
          )}
        >
          {collapsed ? (
            <PanelLeftOpen size={14} />
          ) : (
            <span className="inline-flex items-center gap-1.5 text-xs">
              <PanelLeftClose size={14} /> Collapse
            </span>
          )}
        </button>
      )}
    </aside>
  );
}
