-- Optional staging URL per website + per-audit environment tag.
--
-- When a website has `staging_url` set, the "Run SEO audit" button in the UI
-- offers both Live (base_url) and Staging (staging_url) targets. Every audit
-- row records which environment it ran against, so history stays unambiguous.
--
-- Fully additive — existing audits default to `target_environment='live'`
-- and `target_url=NULL` (the UI falls back to website.base_url in that case).

alter table public.websites
  add column if not exists staging_url text;

comment on column public.websites.staging_url is
  'Optional staging URL. When set, SEO audits can run against either the live base_url or this staging URL.';

alter table public.seo_audits
  add column if not exists target_environment text
    check (target_environment in ('live','staging')) default 'live',
  add column if not exists target_url text;

comment on column public.seo_audits.target_environment is
  'Which environment this audit ran against (live or staging).';
comment on column public.seo_audits.target_url is
  'The actual URL that was audited (resolved at run time from website.base_url or website.staging_url).';

-- Ask PostgREST to reload its schema cache so the new columns are immediately
-- usable from the JS client without a redeploy.
notify pgrst, 'reload schema';
