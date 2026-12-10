-- Home-page links moved out of the public repo (10 Dec 2026).
-- js/links.js used to hold the URLs of the team's Google Sheets, Apps Script web apps, Drive folders and forms.
-- This repo is public (GitHub Pages), so every one of them was world-readable. They now live in this table,
-- readable only by signed-in staff (never anon). The rows themselves are loaded in the Supabase SQL editor
-- and are deliberately NOT in this repo: a seed file here would publish them again.
--   insert into public.internal_links (grp, sort, label, url) values ('grp.daily', 101, 'Label', 'https://...');
create table if not exists public.internal_links (
  id    bigint generated always as identity primary key,
  grp   text not null,          -- grp.daily | grp.capture | grp.reference | grp.training | grp.admin | grp.source
  sort  int  not null default 0,
  label text not null,
  url   text,                   -- null = the label exists but nobody has a link for it yet (shown greyed out)
  unique (grp, label)
);
alter table public.internal_links enable row level security;
revoke all on public.internal_links from anon;
grant select on public.internal_links to authenticated;
drop policy if exists internal_links_read on public.internal_links;
create policy internal_links_read on public.internal_links for select to authenticated using (true);
