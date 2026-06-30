"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";

/**
 * Slim brand-coloured progress bar across the very top of the viewport.
 * Animates on every pathname change — fills to ~80% within ~200ms then
 * holds, jumping to 100% and fading out when the new page commits.
 *
 * This complements both:
 *   - the per-link spinner (NavItem.tsx, click-level feedback), and
 *   - the page-level loading.tsx (full-fallback while server renders)
 *
 * Together they cover instant click feedback (NavItem), in-flight global
 * indicator (this bar), and slow-route fallback (loading.tsx).
 */
export function NavProgressBar() {
  const pathname = usePathname();
  const [progress, setProgress] = useState(0);
  const [visible, setVisible] = useState(false);

  // Whenever the pathname changes, briefly run a fake-progress animation.
  useEffect(() => {
    let cancelled = false;
    setVisible(true);
    setProgress(20);

    const t1 = setTimeout(() => {
      if (!cancelled) setProgress(60);
    }, 80);
    const t2 = setTimeout(() => {
      if (!cancelled) setProgress(85);
    }, 250);
    // After the route has committed, finish & fade.
    const t3 = setTimeout(() => {
      if (cancelled) return;
      setProgress(100);
      const t4 = setTimeout(() => setVisible(false), 200);
      return () => clearTimeout(t4);
    }, 500);

    return () => {
      cancelled = true;
      clearTimeout(t1);
      clearTimeout(t2);
      clearTimeout(t3);
    };
  }, [pathname]);

  // Reset the bar when it goes invisible so the next nav starts fresh.
  useEffect(() => {
    if (!visible) {
      const t = setTimeout(() => setProgress(0), 100);
      return () => clearTimeout(t);
    }
  }, [visible]);

  return (
    <div
      aria-hidden
      className="pointer-events-none fixed top-0 inset-x-0 z-[60] h-0.5"
      style={{
        opacity: visible ? 1 : 0,
        transition: "opacity 200ms ease-out",
      }}
    >
      <div
        className="h-full bg-brand-600 shadow-[0_0_8px_rgba(30,64,175,0.5)]"
        style={{
          width: `${progress}%`,
          transition: "width 200ms ease-out",
        }}
      />
    </div>
  );
}
