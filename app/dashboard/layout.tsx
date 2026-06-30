import { DashboardShell } from "@/components/DashboardShell";
import { MonitorHeartbeat } from "@/components/MonitorHeartbeat";
import { requireAuthUser } from "@/lib/auth";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Backend-aware auth gate — picks Supabase or NextAuth based on the
  // AUTH_BACKEND env var. Redirects to /login when no session.
  const user = await requireAuthUser();

  return (
    <DashboardShell email={user.email}>
      {/* Dead-man banner — visible only when the cron is stale or absent. */}
      <MonitorHeartbeat />
      {children}
    </DashboardShell>
  );
}
