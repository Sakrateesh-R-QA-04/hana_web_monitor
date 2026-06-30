"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { HanaLoader, HanaLoaderOverlay } from "@/components/HanaLoader";

export function AddWebsiteForm() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [stagingUrl, setStagingUrl] = useState("");
  const [sitemapUrl, setSitemapUrl] = useState("");
  const [interval, setInterval] = useState<number>(5);
  const [threshold, setThreshold] = useState<number>(2);
  const [alertEmail, setAlertEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Phase D — Go-Live Checklist config (all optional / advanced)
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [redirectMap, setRedirectMap] = useState("");
  const [categoryPattern, setCategoryPattern] = useState("");
  const [productPattern, setProductPattern] = useState("");
  const [minProducts, setMinProducts] = useState<number>(12);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/websites", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name,
          base_url: baseUrl,
          staging_url: stagingUrl || null,
          interval_minutes: interval,
          alert_threshold: threshold,
          alert_email: alertEmail || null,
          sitemap_url: sitemapUrl || null,
          redirect_map: redirectMap,
          category_url_pattern: categoryPattern || null,
          product_url_pattern: productPattern || null,
          min_products_per_category: minProducts,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? "Failed to add website");
      }
      const { website } = await res.json();
      // Kick off an immediate sitemap sync so the site shows routes right away.
      // Failures are non-fatal (sitemap may not exist); user can sync manually
      // later or add routes by hand.
      try {
        const syncRes = await fetch(`/api/websites/${website.id}/sync`, {
          method: "POST",
        });
        if (!syncRes.ok) {
          const body = await syncRes.json().catch(() => ({}));
          console.warn("Sitemap auto-sync failed:", body.error);
        }
      } catch (e) {
        console.warn("Sitemap auto-sync errored:", e);
      }
      setName("");
      setBaseUrl("");
      setStagingUrl("");
      setSitemapUrl("");
      setAlertEmail("");
      setInterval(5);
      setThreshold(2);
      setRedirectMap("");
      setCategoryPattern("");
      setProductPattern("");
      setMinProducts(12);
      setAdvancedOpen(false);
      setOpen(false);
      router.refresh();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-3 py-2 text-sm text-white hover:bg-brand-700"
      >
        <Plus size={16} /> Add website
      </button>
    );
  }

  return (
    <form onSubmit={onSubmit} className="card p-4 space-y-3">
      <div className="grid gap-3 md:grid-cols-2">
        <label className="block">
          <span className="text-sm">Site name</span>
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Marketing site"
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

      <p className="text-xs text-[color:var(--muted)]">
        On save, we'll fetch the sitemap and add every discovered path as a route.
        You can add or remove individual routes later.
      </p>

      {/* Phase D — Go-Live Checklist config (all optional) */}
      <div className="border-t pt-3">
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
                One per line. Each entry is verified to 301/308 during the
                SEO audit. Use <code>/old -&gt; /new</code> to pin an expected
                destination, or just the old path to accept any redirect.
                Lines starting with <code>#</code> are ignored.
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
                <span className="text-xs text-[color:var(--muted)]">
                  Route paths matching this are treated as category pages.
                  Blank = use default.
                </span>
              </label>
              <label className="block">
                <span className="text-sm">Product URL pattern (regex)</span>
                <input
                  value={productPattern}
                  onChange={(e) => setProductPattern(e.target.value)}
                  placeholder="(product|/p/)"
                  className="mt-1 w-full rounded-md border bg-transparent px-3 py-2 font-mono text-xs"
                />
                <span className="text-xs text-[color:var(--muted)]">
                  Internal links matching this count as products on category
                  pages. Blank = use default.
                </span>
              </label>
              <label className="block">
                <span className="text-sm">Min products per category</span>
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={minProducts}
                  onChange={(e) => setMinProducts(Number(e.target.value) || 12)}
                  className="mt-1 w-full rounded-md border bg-transparent px-3 py-2"
                />
                <span className="text-xs text-[color:var(--muted)]">
                  Categories below this threshold are flagged.
                </span>
              </label>
            </div>
          </div>
        )}
      </div>

      {error && <p className="text-sm text-down">{error}</p>}

      <div className="flex items-center gap-2">
        <button
          type="submit"
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-3 py-2 text-sm text-white hover:bg-brand-700 disabled:opacity-60"
        >
          {loading && <HanaLoader size={14} />}
          {loading ? "Adding…" : "Add & sync sitemap"}
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="rounded-md border px-3 py-2 text-sm hover:bg-[color:var(--bg)]"
        >
          Cancel
        </button>
      </div>

      <HanaLoaderOverlay
        show={loading}
        label="Adding website & syncing sitemap…"
      />
    </form>
  );
}
