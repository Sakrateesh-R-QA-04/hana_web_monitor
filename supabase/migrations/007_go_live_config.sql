-- Per-website configuration for two Go-Live Checklist rules:
--
--   1. `old-url-redirects` — list of old paths from the previous website
--      (or a migration) that must 301/308 redirect to somewhere that works.
--      Stored as a JSON array so each entry can optionally pin an expected
--      destination.
--
--   2. `category-product-count` — the "every category page has ≥12 products"
--      rule (Freshdesk checklist item 16). Three optional knobs:
--        - category_url_pattern: regex to identify category/collection pages
--        - product_url_pattern : regex to identify product-link paths
--        - min_products_per_category: the floor (default 12)
--
-- All fields are optional — sites without migration data / unusual URL
-- shapes keep working unchanged. The redirect rule only emits when
-- redirect_map has ≥1 entry.

alter table public.websites
  add column if not exists redirect_map jsonb default '[]'::jsonb,
  add column if not exists category_url_pattern text,
  add column if not exists product_url_pattern text,
  add column if not exists min_products_per_category smallint default 12;

comment on column public.websites.redirect_map is
  'Array of {old, expected?} objects. Each entry is a path (relative to base_url) that must 301/308 redirect. If expected is given, the redirect must land on that path.';
comment on column public.websites.category_url_pattern is
  'Regex (as string) matching route paths that should be treated as category pages. When null, defaults to (category|collection|occasions|shop-by|flowers-for).';
comment on column public.websites.product_url_pattern is
  'Regex (as string) matching internal hrefs that count as product links. When null, defaults to (product|/p/).';
comment on column public.websites.min_products_per_category is
  'Minimum number of product links expected on every category page. Defaults to 12 per Hana pre-launch checklist.';

notify pgrst, 'reload schema';
