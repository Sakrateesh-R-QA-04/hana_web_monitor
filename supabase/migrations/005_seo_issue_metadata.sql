-- Adds structured metadata to seo_issues so SEO engineers can see:
--   - what the current value is   (e.g. the too-long <title> text)
--   - where it lives              (selector / element / url)
--   - the recommended fix         (plain-English steps)
--   - why it matters              (SEO impact)
--   - an optional evidence snippet
--
-- Everything is optional — old issues keep working (metadata will be null).
alter table public.seo_issues
  add column if not exists metadata jsonb;

comment on column public.seo_issues.metadata is
  'Structured issue details: { current_value, expected_value, location, evidence, fix, why, reference_url }. Optional.';
