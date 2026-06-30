import { HanaLoader } from "@/components/HanaLoader";

/**
 * Default loading state shown by Next.js when navigating between dashboard
 * pages. Cascades to all nested routes (websites, logs, alerts, SEO,
 * compatibility) unless a route has its own loading.tsx.
 *
 * The layout already renders the sidebar — only `children` is replaced by
 * this component during the transition, so the sidebar stays visible and
 * navigation feels anchored.
 */
export default function DashboardLoading() {
  return (
    <div className="min-h-[60vh] grid place-items-center">
      <HanaLoader size={48} label="Loading…" />
    </div>
  );
}
