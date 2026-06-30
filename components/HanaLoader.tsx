"use client";

import Image from "next/image";
import { cn } from "@/lib/utils";

/**
 * Branded loading indicator. The Hana logo sits motionless at the centre
 * while a thin brand-coloured ring rotates around it — same visual language
 * as the material indeterminate spinner but with the product mark at the
 * heart so users can tell at a glance that the system is working.
 *
 * Sizes:
 *   - size  14–20  → ring too small to read; logo gently pulses instead
 *   - size  24+    → ring around static logo (recommended default: 40)
 *
 * Accessibility:
 *   - Wraps an aria-live region so screen readers announce when `label`
 *     changes. The ring itself is decorative.
 */
export function HanaLoader({
  size = 40,
  label,
  className,
}: {
  /** Logo edge length in px. Ring draws ~50% larger around it. */
  size?: number;
  /** Optional caption under the spinner (e.g. "Signing in…"). */
  label?: string;
  className?: string;
}) {
  const showRing = size >= 24;
  const ringSize = showRing ? Math.round(size * 1.55) : size;
  // Ring stroke width scales with size but stays readable at small sizes.
  const strokeWidth = Math.max(2, Math.round(size / 18));

  return (
    <div
      className={cn("inline-flex flex-col items-center gap-2", className)}
      role="status"
      aria-live="polite"
    >
      <div
        className="relative grid place-items-center"
        style={{ width: ringSize, height: ringSize }}
      >
        {showRing && (
          <span
            aria-hidden
            className="absolute inset-0 rounded-full border-brand-500/20 border-t-brand-600 animate-spin"
            style={{ borderWidth: strokeWidth }}
          />
        )}
        <Image
          src="/hana-logo.webp"
          alt=""
          width={size}
          height={size}
          aria-hidden
          className={cn(
            "rounded-full select-none",
            !showRing && "animate-pulse"
          )}
          priority={false}
        />
      </div>
      {label && (
        <span className="text-xs text-[color:var(--muted)] font-medium">
          {label}
        </span>
      )}
      {!label && <span className="sr-only">Loading</span>}
    </div>
  );
}

/**
 * Full-screen blocking overlay — use for actions where the page would
 * otherwise appear unresponsive (sign-in, initial fetch with sitemap sync,
 * any operation that doesn't have its own in-flow spinner).
 *
 * Rendered as a fixed-position dimmer + centred card containing `HanaLoader`.
 * Click-through is blocked (no `onClick={close}`) — this is intentional for
 * actions that shouldn't be cancellable mid-flight.
 */
export function HanaLoaderOverlay({
  label = "Loading…",
  show = true,
}: {
  label?: string;
  /** Set to false to unmount the overlay. Lets the caller inline-toggle it. */
  show?: boolean;
}) {
  if (!show) return null;
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/30 backdrop-blur-sm"
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <div className="flex flex-col items-center gap-3 rounded-xl border bg-[color:var(--card)] px-8 py-6 shadow-2xl">
        <HanaLoader size={48} />
        <span className="text-sm font-medium">{label}</span>
      </div>
    </div>
  );
}
