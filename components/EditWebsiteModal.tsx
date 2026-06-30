"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Pencil, X } from "lucide-react";
import type { Website } from "@/types/database";
import { HanaLoader, HanaLoaderOverlay } from "@/components/HanaLoader";

/**
 * Modal-based edit form for a single website. Pre-fills every field from
 * the current website row, lets the user edit any of them, and submits
 * the full payload via PATCH /api/websites/[id].
 *
 * The PATCH endpoint validates with `websiteUpdateSchema` so all fields
 * (including the redirect-map textarea) get the same normalisation as
 * the create flow.
 *
 * Usage:
 *   <EditWebsiteModal website={w} />
 *
 * Renders an icon-only edit button by default; clicking opens the modal.
 */
export function EditWebsiteModal({
  website,
  buttonClassName,
  buttonLabel,
}: {
  website: Website;
  /** Override the default icon-button styling (e.g. when used in a menu). */
  buttonClassName?: string;
  /** Optional label rendered after the pencil icon. */
  buttonLabel?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Form state — initialised lazily when the modal first opens so future
  // updates from the parent don't fight a user mid-edit.
  const [name, setName] = useState(website.name);
  const [baseUrl, setBaseUrl] = useState(website.base_url);
  const [stagingUrl, setStagingUrl] = useState(website.staging_url ?? "");
  const [sitemapUrl, setSitemapUrl] = useState(website.sitemap_url ?? "");
  const [interval, setInterval] = useState<number>(website.interval_minutes);
  const [threshold, setThreshold] = useState<number>(website.alert_threshold);
  const [alertEmail, setAlertEmail] = useState(website.alert_email ?? "");

  const [autoSync, setAutoSync] = useState<boolean>(
    website.sitemap_auto_sync ?? true
  );
  const [syncIntervalHours, setSyncIntervalHours] = useState<number>(
    website.sitemap_sync_interval_hours ?? 6
  );

  // Advanced — Go-Live Checklist config
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [redirectMap, setRedirectMap] = useState<string>(
    serialiseRedirectMap(website.redirect_map ?? [])
  );
  const [categoryPattern, setCategoryPattern] = useState(
    website.category_url_pattern ?? ""
  );
  const [productPattern, setProductPattern] = useState(
    website.product_url_pattern ?? ""
  );
  const [minProducts, setMinProducts] = useState<number>(
    website.min_products_per_category ?? 12
  );

  // Reset form state every time the modal opens — so edits from a
  // previous open don't leak forward if the user cancels.
  useEffect(() => {
    if (!open) return;
    setName(website.name);
    setBaseUrl(website.base_url);
    setStagingUrl(website.staging_url ?? "");
    setSitemapUrl(website.sitemap_url ?? "");
    setInterval(website.interval_minutes);
    setThreshold(website.alert_threshold);
    setAlertEmail(website.alert_email ?? "");
    setAutoSync(website.sitemap_auto_sync ?? true);
    setSyncIntervalHours(website.sitemap_sync_interval_hours ?? 6);
    setRedirectMap(serialiseRedirectMap(website.redirect_map ?? []));
    setCategoryPattern(website.category_url_pattern ?? "");
    setProductPattern(website.product_url_pattern ?? "");
    setMinProducts(website.min_products_per_category ?? 12);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, website]);

  // Esc to close.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/websites/${website.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name,
          base_url: baseUrl,
          staging_url: stagingUrl || null,
          interval_minutes: interval,
          alert_threshold: threshold,
          alert_email: alertEmail || null,
          sitemap_url: sitemapUrl || null,
          sitemap_auto_sync: autoSync,
          sitemap_sync_interval_hours: syncIntervalHours,
          redirect_map: redirectMap,
          category_url_pattern: categoryPattern || null,
          product_url_pattern: productPattern || null,
          min_products_per_category: minProducts,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? "Failed to update website");
      }
      setOpen(false);
      router.refresh();
    } catch (e: any) {
      setError(e?.message ?? "Update failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        aria-label={`Edit ${website.name}`}
        title="Edit website"
        className={
          buttonClassName ??
          "h-8 w-8 grid place-items-center rounded-md border hover:bg-[color:var(--bg)]"
        }
      >
        <Pencil size={14} />
        {buttonLabel && <span className="ml-1.5 text-sm">{buttonLabel}</span>}
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4 text-left"
          onClick={() => !busy && setOpen(false)}
        >
          <form
            onSubmit={onSubmit}
            onClick={(e) => e.stopPropagation()}
            className="card w-full max-w-2xl max-h-[90vh] overflow-y-auto p-5 shadow-xl text-left"
            role="dialog"
            aria-modal="true"
            aria-labelledby="edit-website-title"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2
                  id="edit-website-title"
                  className="text-lg font-semibold inline-flex items-center gap-2"
                >
                  <Pencil size={16} /> Edit website
                </h2>
                <p className="text-xs text-[color:var(--muted)] mt-0.5">
                  Changes apply on the next monitor sweep / SEO audit.
                </p>
              </div>
              <button
                type="button"
                onClick={() => !busy && setOpen(false)}
                aria-label="Close"
                className="h-7 w-7 grid place-items-center rounded-md border hover:bg-[color:var(--bg)]"
              >
                <X size={14} />
              </button>
            </div>

            <div className="mt-4 grid gap-3 md:grid-cols-2">
              <label className="block">
                <span className="text-sm">Site name</span>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="mt-1 w-full rounded-md border bg-transparent px-3 py-2"
                />
              </label>
              <label className="block">
                <span className="text-sm">Base URL (live)</span>
                <input
                  required
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://example.com"
                  className="mt-1 w-full rounded-md border bg-transparent px-3 py-2"
                />
              </label>
              <label className="block">
                <span className="text-sm">Staging URL (optional)</span>
                <input
                  value={stagingUrl}
                  onChange={(e) => setStagingUrl(e.target.value)}
                  placeholder="https://staging.example.com"
                  className="mt-1 w-full rounded-md border bg-transparent px-3 py-2"
                />
                <span className="text-xs text-[color:var(--muted)]">
                  When set, SEO audits can run against either Live or Staging.
                </span>
              </label>
              <label className="block">
                <span className="text-sm">Sitemap URL (optional)</span>
                <input
                  value={sitemapUrl}
                  onChange={(e) => setSitemapUrl(e.target.value)}
                  placeholder="Defaults to /sitemap.xml"
                  className="mt-1 w-full rounded-md border bg-transparent px-3 py-2"
                />
              </label>
              <div className="md:col-span-2 rounded-md border bg-[color:var(--bg)]/50 p-3">
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={autoSync}
                    onChange={(e) => setAutoSync(e.target.checked)}
                    className="h-4 w-4"
                  />
                  <span className="font-medium">Auto-sync sitemap</span>
                </label>
                <div className="mt-2 grid gap-2 sm:grid-cols-[auto_1fr] sm:items-center">
                  <span className="text-sm text-[color:var(--muted)]">
                    Check every
                  </span>
                  <select
                    value={syncIntervalHours}
                    onChange={(e) =>
                      setSyncIntervalHours(Number(e.target.value))
                    }
                    disabled={!autoSync}
                    className="rounded-md border bg-transparent px-3 py-1.5 text-sm w-full sm:max-w-[12rem] disabled:opacity-60"
                  >
                    <option value={1}>1 hour</option>
                    <option value={3}>3 hours</option>
                    <option value={6}>6 hours (default)</option>
                    <option value={12}>12 hours</option>
                    <option value={24}>24 hours</option>
                    <option value={72}>3 days</option>
                    <option value={168}>1 week</option>
                  </select>
                </div>
                <p className="mt-2 text-xs text-[color:var(--muted)]">
                  When on, the daemon polls{" "}
                  <code className="font-mono">sitemap.xml</code> on this
                  schedule. New paths become active routes; paths that
                  disappear get deactivated (history preserved). Uses
                  HTTP cache headers so unchanged sitemaps cost almost
                  nothing.
                </p>
              </div>
              <label className="block">
                <span className="text-sm">Check interval</span>
                <select
                  value={interval}
                  onChange={(e) => setInterval(Number(e.target.value))}
                  className="mt-1 w-full rounded-md border bg-transparent px-3 py-2"
                >
                  {[1, 5, 10, 15, 30, 60].map((m) => (
                    <option key={m} value={m}>
                      every {m} min
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="text-sm">Alert after N consecutive failures</span>
                <select
                  value={threshold}
                  onChange={(e) => setThreshold(Number(e.target.value))}
                  className="mt-1 w-full rounded-md border bg-transparent px-3 py-2"
                >
                  <option value={1}>1 (immediate)</option>
                  <option value={2}>2 checks</option>
                  <option value={3}>3 checks</option>
                  <option value={5}>5 checks</option>
                </select>
                <span className="text-xs text-[color:var(--muted)]">
                  Suppresses alerts for brief blips. 2–3 is usually right.
                </span>
              </label>
              <label className="block md:col-span-2">
                <span className="text-sm">Alert email (optional)</span>
                <input
                  type="email"
                  value={alertEmail}
                  onChange={(e) => setAlertEmail(e.target.value)}
                  placeholder="oncall@company.com"
                  className="mt-1 w-full rounded-md border bg-transparent px-3 py-2"
                />
              </label>

            </div>

            {/* Advanced — Go-Live Checklist config */}
            <div className="border-t pt-3 mt-4">
              <button
                type="button"
                onClick={() => setAdvancedOpen((v) => !v)}
                className="text-sm text-brand-600 hover:underline inline-flex items-center gap-1"
              >
                {advancedOpen ? "▾" : "▸"} Go-Live Checklist settings (advanced, optional)
              </button>

              {advancedOpen && (
                <div className="mt-3 space-y-3">
                  <label className="block">
                    <span className="text-sm">Old-URL redirects</span>
                    <textarea
                      value={redirectMap}
                      onChange={(e) => setRedirectMap(e.target.value)}
                      rows={5}
                      placeholder={
                        "/old-about-us -> /about\n/promo-2023 => /offers\n/legacy-path"
                      }
                      className="mt-1 w-full rounded-md border bg-transparent px-3 py-2 font-mono text-xs"
                    />
                    <span className="text-xs text-[color:var(--muted)]">
                      One per line. Use <code>/old -&gt; /new</code> to pin
                      an expected destination, or just the old path to accept
                      any redirect. Lines starting with <code>#</code> are
                      ignored.
                    </span>
                  </label>

                  <div className="grid gap-3 md:grid-cols-2">
                    <label className="block">
                      <span className="text-sm">Category URL pattern (regex)</span>
                      <input
                        value={categoryPattern}
                        onChange={(e) => setCategoryPattern(e.target.value)}
                        placeholder="(category|collection|occasions)"
                        className="mt-1 w-full rounded-md border bg-transparent px-3 py-2 font-mono text-xs"
                      />
                    </label>
                    <label className="block">
                      <span className="text-sm">Product URL pattern (regex)</span>
                      <input
                        value={productPattern}
                        onChange={(e) => setProductPattern(e.target.value)}
                        placeholder="(product|/p/)"
                        className="mt-1 w-full rounded-md border bg-transparent px-3 py-2 font-mono text-xs"
                      />
                    </label>
                    <label className="block">
                      <span className="text-sm">Min products per category</span>
                      <input
                        type="number"
                        min={1}
                        max={200}
                        value={minProducts}
                        onChange={(e) =>
                          setMinProducts(Number(e.target.value) || 12)
                        }
                        className="mt-1 w-full rounded-md border bg-transparent px-3 py-2"
                      />
                    </label>
                  </div>
                </div>
              )}
            </div>

            {error && <p className="mt-3 text-sm text-down">{error}</p>}

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => !busy && setOpen(false)}
                className="rounded-md border px-3 py-1.5 text-sm hover:bg-[color:var(--bg)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-3 py-1.5 text-sm text-white hover:bg-brand-700 disabled:opacity-60"
              >
                {busy && <HanaLoader size={14} />}
                {busy ? "Saving…" : "Save changes"}
              </button>
            </div>

            <HanaLoaderOverlay show={busy} label="Saving website…" />
          </form>
        </div>
      )}
    </>
  );
}

/**
 * Render a redirect-map array back to the textarea format the form
 * understands (`/old -> /new` per line, just `/old` when no expected).
 */
function serialiseRedirectMap(
  entries: Array<{ old: string; expected?: string | null }>
): string {
  return entries
    .map((e) => (e.expected ? `${e.old} -> ${e.expected}` : e.old))
    .join("\n");
}
