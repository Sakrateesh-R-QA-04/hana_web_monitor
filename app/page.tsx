import { redirect } from "next/navigation";

/**
 * Internal-only app: no marketing landing page.
 * Send every visitor through the auth guard — middleware will redirect to
 * /login if they're not signed in, or /dashboard if they are.
 */
export default function RootPage() {
  redirect("/dashboard");
}
