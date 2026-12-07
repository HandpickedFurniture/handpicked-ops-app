-- Tookan from the cloud (user, 7 Dec 2026): the Step scheduler's Stage 3 puts the plan on Tookan through the
-- edge function tookan-dispatch (official Tookan API, key in the Edge Function secret TOOKAN_API_KEY, set by
-- the user in the Supabase dashboard; never in this repo). Every reassign / create it makes is logged here.
-- Only the service role writes; signed-in staff read.
create table if not exists public.tookan_dispatch_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor text,                 -- who pressed Apply (email)
  plan_date date,
  city text,
  kind text,                  -- assign | create
  order_id text,
  job_id text,                -- Tookan task id
  agent text,                 -- 'Handpicked T3'
  ok boolean,
  message text                -- Tookan's answer
);
create index if not exists tookan_dispatch_log_day on public.tookan_dispatch_log(plan_date);
alter table public.tookan_dispatch_log enable row level security;
revoke all on public.tookan_dispatch_log from anon;
grant select on public.tookan_dispatch_log to authenticated;
drop policy if exists tookan_dispatch_log_read on public.tookan_dispatch_log;
create policy tookan_dispatch_log_read on public.tookan_dispatch_log for select to authenticated using (true);
