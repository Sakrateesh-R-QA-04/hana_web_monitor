import Link from "next/link";
import { notFound } from "next/navigation";
import { format, formatDistanceToNow } from "date-fns";
import { getWebsite } from "@/services/websites";
import { listRecentBuilds } from "@/services/compatData";
import { getSignedUrl } from "@/lib/storage";
import { CompatBuildResults } from "@/components/CompatBuildResults";
import { RunCompatTestButton } from "@/components/RunCompatTestButton";
import type { CompatBuild, CompatScreenshot } from "@/types/database";

export const dynamic = "force-dynamic";

const BUCKET = "compat-screenshots";
const SIGNED_URL_TTL_SECONDS = 60 * 60;

type SearchParams = { build?: string };

export default async function CompatPage(
  props: {
    params: Promise<{ id: string }>;
    searchParams: Promise<SearchParams>;
  }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const website = await getWebsite(params.id);
  if (!website) notFound();

  // Backend-aware compat-build list — Supabase or MSSQL via USE_MSSQL.
  const buildList = await listRecentBuilds(website.id, 20);

  // Pick which build to display: ?build= if specified, else the newest.
  const selectedId = searchParams?.build ?? buildList[0]?.id ?? null;
  const selected = selectedId
    ? buildList.find((b) => b.id === selectedId) ?? null
    : null;

  // Resolve signed URLs server-side so the client component gets renderable
  // image src attributes without needing service-role access.
  let selectedWithUrls:
    | (CompatBuild & {
        screenshots: Array<CompatScreenshot & { signed_url?: string | null }>;
      })
    | null = null;

  if (selected) {
    // Backend-aware via lib/storage — STORAGE_BACKEND picks Supabase
    // CDN URLs or our own /api/storage/* route with HMAC signatures.
    const signed = await Promise.all(
      (selected.screenshots ?? []).map(async (s) => {
        if (!s.storage_path) return { ...s, signed_url: null };
        const url = await getSignedUrl(
          BUCKET,
          s.storage_path,
          SIGNED_URL_TTL_SECONDS
        );
        return { ...s, signed_url: url };
      })
    );
    selectedWithUrls = { ...selected, screenshots: signed };
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="text-xs text-[color:var(--muted)]">
            <Link href="/dashboard/websites" className="hover:underline">
              Websites
            </Link>{" "}
            /{" "}
            <Link
              href={`/dashboard/websites/${website.id}`}
              className="hover:underline"
            >
              {website.name}
            </Link>{" "}
            / Compatibility
          </div>
          <h1 className="text-2xl font-semibold">
            Compatibility — {website.name}
          </h1>
          <p className="text-sm text-[color:var(--muted)]">
            Cross-browser screenshots via Playwright (Chromium + Firefox +
            WebKit). Runs locally — no external API costs.
          </p>
        </div>
        <RunCompatTestButton
          websiteId={website.id}
          stagingUrl={website.staging_url}
        />
      </div>

      {/* Build history picker */}
      {buildList.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-[color:var(--muted)]">History:</span>
          {buildList.slice(0, 5).map((b) => {
            const active = b.id === selectedId;
            const label = `${format(new Date(b.started_at), "MMM d, HH:mm")} · ${b.status}`;
            const cls = active
              ? "bg-brand-50 dark:bg-brand-600/10 border-brand-500/40 text-brand-700 dark:text-brand-500"
              : "hover:bg-[color:var(--bg)]";
            return active ? (
              <span
                key={b.id}
                className={`rounded-md border px-2.5 py-1 font-medium ${cls}`}
              >
                {label}
              </span>
            ) : (
              <Link
                key={b.id}
                href={`/dashboard/websites/${website.id}/compat?build=${b.id}`}
                className={`rounded-md border px-2.5 py-1 ${cls}`}
              >
                {label}
              </Link>
            );
          })}
        </div>
      ) : null}

      {selectedWithUrls ? (
        <CompatBuildResults
          websiteId={website.id}
          initialBuild={selectedWithUrls}
        />
      ) : (
        <div className="card p-8 text-center">
          <div className="text-sm text-[color:var(--muted)]">
            No compatibility tests yet for this website.
          </div>
          <div className="mt-2 text-xs text-[color:var(--muted)]">
            Click <strong>Run compatibility test</strong> above to capture
            screenshots across Chromium, Firefox, and WebKit.
          </div>
        </div>
      )}
    </div>
  );
}
