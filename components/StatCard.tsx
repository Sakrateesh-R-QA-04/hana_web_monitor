import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";

/**
 * Compact stat card with optional icon, label, value, and hint.
 *
 * The icon, when supplied, sits in a tinted square in the top-right
 * corner — provides a quick visual anchor for the metric without
 * dominating the layout.
 *
 * When `href` is provided the entire card becomes a Next link with a
 * subtle hover affordance. Used by the dashboard's "Down" card to deep
 * link into the websites list pre-filtered to the failing sites.
 */
export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = "neutral",
  href,
}: {
  label: string;
  value: string;
  hint?: string;
  icon?: LucideIcon;
  tone?: "neutral" | "up" | "down" | "warn";
  href?: string;
}) {
  const tintClass =
    tone === "up"
      ? "bg-up/10 text-up"
      : tone === "down"
        ? "bg-down/10 text-down"
        : tone === "warn"
          ? "bg-warn/10 text-warn"
          : "bg-brand-500/10 text-brand-600";

  const body = (
    <>
      <div className="flex items-start justify-between gap-2">
        <div className="text-xs text-[color:var(--muted)] font-medium uppercase tracking-wide">
          {label}
        </div>
        {Icon && (
          <div
            className={cn(
              "h-7 w-7 grid place-items-center rounded-md shrink-0",
              tintClass
            )}
          >
            <Icon size={14} aria-hidden />
          </div>
        )}
      </div>
      <div
        className={cn(
          "mt-1 text-2xl font-semibold leading-tight",
          tone === "up" && "text-up",
          tone === "down" && "text-down",
          tone === "warn" && "text-warn"
        )}
      >
        {value}
      </div>
      <div
        className={cn(
          "mt-auto pt-2 text-xs text-[color:var(--muted)]",
          !hint && "invisible select-none"
        )}
        aria-hidden={!hint}
      >
        {hint ?? "—"}
      </div>
    </>
  );

  // Static (non-link) variant — the original behaviour.
  if (!href) {
    return <div className="card p-4 h-full flex flex-col">{body}</div>;
  }

  // Link variant. focus-visible ring matches the rest of the dashboard.
  return (
    <Link
      href={href}
      className="card p-4 h-full flex flex-col transition-colors hover:bg-[color:var(--bg)] hover:border-[color:var(--border-strong,currentColor)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600/40"
    >
      {body}
    </Link>
  );
}
