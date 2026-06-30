"use client";

import Link from "next/link";
import { useLinkStatus } from "next/link";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Drop-in replacement for `next/link` that shows a small inline spinner
 * to the right of its content while the navigation is in flight.
 *
 * Used for table-row links to website detail pages so users see immediate
 * "click registered" feedback for slow data fetches, in addition to the
 * existing top-of-viewport NavProgressBar.
 *
 * `useLinkStatus` only works inside descendants of `<Link>`, so we split
 * the visible content into a tiny child component below.
 */
function LinkBody({
  children,
  className,
  spinnerSize = 12,
}: {
  children: React.ReactNode;
  className?: string;
  spinnerSize?: number;
}) {
  const { pending } = useLinkStatus();
  return (
    <span className={cn("inline-flex items-center gap-1.5", className)}>
      {children}
      {pending && (
        <Loader2
          size={spinnerSize}
          className="animate-spin text-brand-600 shrink-0"
          aria-hidden
        />
      )}
      {pending && <span className="sr-only">Loading…</span>}
    </span>
  );
}

export function LoadingLink({
  href,
  children,
  className,
  bodyClassName,
  spinnerSize,
  prefetch,
  onClick,
}: {
  href: string;
  children: React.ReactNode;
  /** Class on the outer <Link> (handles hover state, color, etc.) */
  className?: string;
  /** Class on the inner span that hosts the spinner. */
  bodyClassName?: string;
  spinnerSize?: number;
  prefetch?: boolean;
  onClick?: React.MouseEventHandler<HTMLAnchorElement>;
}) {
  return (
    <Link
      href={href}
      className={className}
      prefetch={prefetch}
      onClick={onClick}
    >
      <LinkBody className={bodyClassName} spinnerSize={spinnerSize}>
        {children}
      </LinkBody>
    </Link>
  );
}
