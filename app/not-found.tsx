import Link from "next/link";

export default function NotFound() {
  return (
    <main className="min-h-screen grid place-items-center px-4 text-center">
      <div>
        <div className="text-sm text-[color:var(--muted)]">404</div>
        <h1 className="text-2xl font-semibold mt-1">Page not found</h1>
        <Link
          href="/dashboard"
          className="inline-block mt-4 rounded-md bg-brand-600 px-3 py-1.5 text-sm text-white hover:bg-brand-700"
        >
          Back to dashboard
        </Link>
      </div>
    </main>
  );
}
