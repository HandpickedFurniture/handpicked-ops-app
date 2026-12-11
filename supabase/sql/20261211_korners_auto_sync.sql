-- 11 Dec 2026 (user): Korners (OMS) auto-sync. APPLIED live the same day.
-- Before: korners_task was filled only when someone opened the Step scheduler (8-12 Dec on 11 Dec), so the ISR verdict
-- engine had no OMS evidence for future days. Now pg_cron calls the korners-sync edge function every hour,
-- 06:05-23:05 Dubai (cron is UTC: '5 2-19 * * *'), for today .. today+10.
--
-- Pieces (same pattern as punctuality-sync):
--   Vault secret korners_sync_secret          random; sent as the x-sync-key header; allow-listed in fn_wa_secret
--   fn_korners_run_sync(trigger, days)        security definer; postgres + service_role only (no anon, no authenticated)
--   edge function korners-sync v4             verify_jwt = true (keep); x-sync-key path OR a signed-in user;
--                                             source: ops-app/supabase/functions/korners-sync/index.ts
--   korners_sync_run                          one row per scheduled run (result / error); read: select * from korners_sync_run order by id desc
--   cron job 'handpicked-korners-sync'        select public.fn_korners_run_sync('cron')
-- Stop it:  select cron.unschedule('handpicked-korners-sync');
-- Checked: wrong key -> 403, bare anon key -> 401, correct key -> 200 {teams 16, tasks 92, 11-21 Dec}.

create table if not exists public.korners_sync_run (
  id bigserial primary key,
  at timestamptz not null default now(),
  trigger text,
  result jsonb,
  error text
);
alter table public.korners_sync_run enable row level security;
revoke all on public.korners_sync_run from anon, public;
drop policy if exists korners_sync_run_read on public.korners_sync_run;
create policy korners_sync_run_read on public.korners_sync_run for select to authenticated using (true);
grant select on public.korners_sync_run to authenticated;
grant all on public.korners_sync_run to service_role;
grant usage, select on sequence public.korners_sync_run_id_seq to service_role;

create or replace function public.fn_wa_secret(p_name text)
 returns text language sql security definer set search_path to ''
as $f$
  select decrypted_secret from vault.decrypted_secrets
   where name = p_name and p_name in ('whapi_token', 'wa_webhook_secret', 'expense_capture_secret', 'review_capture_secret', 'punctuality_sync_secret', 'korners_sync_secret')
$f$;

do $$ begin
  if not exists (select 1 from vault.secrets where name = 'korners_sync_secret') then
    perform vault.create_secret(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'korners_sync_secret', 'x-sync-key for the scheduled korners-sync call');
  end if;
end $$;

-- (the Authorization header carries the project's public anon key, exactly as fn_punct_run_sync does; see that function)
-- create or replace function public.fn_korners_run_sync(p_trigger text default 'cron', p_days int default 10) ... net.http_post to
--   /functions/v1/korners-sync, body {trigger, from: Dubai today, to: today + p_days (0..30)}, headers x-sync-key + anon Bearer
-- revoke all on function public.fn_korners_run_sync(text, int) from public, anon, authenticated;
-- grant execute on function public.fn_korners_run_sync(text, int) to postgres, service_role;

select cron.schedule('handpicked-korners-sync', '5 2-19 * * *', $$select public.fn_korners_run_sync('cron')$$);
