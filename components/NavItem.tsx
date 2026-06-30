"use client";

import Link from "next/link";
import { useLinkStatus } from "next/link";
import { Loader2 } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Sidebar navigation link with two visual modes (collapsed = icon-only,
 * expanded = icon + label) and an inline pending indicator that flips
 * the icon to a spinner while Next.js is transitioning to the target
 * route.
 *
 * `useLinkStatus` is a Next 15+ hook that must be called inside a
 * descendant of `<Link>`, not on the link itself — that's why the
 * visual content lives in its own client subcomponent below.
 */
function NavLinkBody({
  label,
  icon: Icon,
  active,
  collapsed,
}: {
  label: string;
  icon: LucideIcon;
  active: boolean;
  collapsed: boolean;
}) {
  const { pending } = useLinkStatus();
  return (
    <span
      className={cn(
        "flex items-center rounded-md text-sm transition-colors",
        collapsed
          ? "h-10 w-10 justify-center"
          : "gap-2 px-2.5 py-2 hover:bg-[color:var(--bg)]",
        !collapsed &&
          active &&
          "bg-brand-50 dark:bg-brand-600/10 text-brand-700 dark:text-brand-500",
        collapsed &&
          active &&
          "bg-brand-50 dark:bg-brand-600/10 text-brand-700 dark:text-brand-500",
        collapsed && !active && "hover:bg-[color:var(--bg)]"
      )}
    >
      {pending ? (
        <Loader2 size={collapsed ? 18 : 16} className="animate-spin text-brand-600" />
      ) : (
        <Icon size={collapsed ? 18 : 16} />
      )}
      {!collapsed && <span>{label}</span>}
      {pending && <span className="sr-only">Loading…</span>}
    </span>
  );
}

export function NavItem({
  href,
  label,
  icon,
  active,
  collapsed = false,
}: {
  href: string;
  label: string;
  icon: LucideIcon;
  active: boolean;
  collapsed?: boolean;
}) {
  return (
    <Link href={href} title={collapsed ? label : undefined} aria-label={label}>
      <NavLinkBody
        label={label}
        icon={icon}
        active={active}
        collapsed={collapsed}
      />
    </Link>
  );
}
