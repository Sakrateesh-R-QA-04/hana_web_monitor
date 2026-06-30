-- ==========================================================
-- Migration 004 — enable realtime on seo_audits
--
-- The dashboard notifications component subscribes to Postgres CDC events
-- so the user is pinged the moment a background SEO audit completes. This
-- migration adds the table to Supabase's realtime publication.
--
-- Idempotent: `ALTER PUBLICATION ... ADD TABLE` errors if the table is
-- already in the publication, so wrap in a DO block.
-- ==========================================================

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'seo_audits'
  ) then
    alter publication supabase_realtime add table public.seo_audits;
  end if;
end$$;
