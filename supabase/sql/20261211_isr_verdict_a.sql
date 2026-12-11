-- 11 Dec 2026 (user): ONE trusted answer to "is this visit a new order, an ISR or a return visit?".
-- Part A: engine switch, review table, verdict function, flag function, listing view. Nothing reads it yet.
--
-- Evidence combined per (order, visit date):
--   1. 3D sheet   - installation_schedule via v_installation_schedule_live, status 'Issue resolution scheduled'
--   2. OMS        - korners_task (task_type REVISIT = ISR, INSTALLATION = install)
--   3. Tookan     - punctuality_job (outcome 'Successful' on an earlier day, counted only when the order was
--                   scheduled as an installation on or before that day, so a tech visit does not count)
--   4. Reviews    - order_isr_review: the Slack research / manual calls; always win
-- Verdicts: new | isr | return_visit. Kill switch: update isr_engine set enabled=false.

create table if not exists public.isr_engine (
  id int primary key default 1 check (id = 1),
  enabled boolean not null default false,
  note text,
  updated_at timestamptz not null default now()
);
insert into public.isr_engine (id, enabled, note)
values (1, false, 'ISR verdict engine. enabled=false restores the old sheet-only flag everywhere.')
on conflict (id) do nothing;
alter table public.isr_engine enable row level security;
drop policy if exists isr_engine_read on public.isr_engine;
create policy isr_engine_read on public.isr_engine for select to authenticated using (true);
revoke all on public.isr_engine from anon, public;
grant select on public.isr_engine to authenticated;

create table if not exists public.order_isr_review (
  id bigserial primary key,
  order_id text not null,
  visit_date date,                       -- null = applies to every visit of the order
  verdict text not null check (verdict in ('new', 'isr', 'return_visit')),
  reason text,
  evidence jsonb not null default '{}'::jsonb,
  source text not null default 'manual', -- claude_daily | claude_adhoc | manual
  reviewed_by text,
  reviewed_at timestamptz not null default now()
);
create index if not exists order_isr_review_lookup on public.order_isr_review (order_id, visit_date, reviewed_at desc);
alter table public.order_isr_review enable row level security;
drop policy if exists order_isr_review_read on public.order_isr_review;
create policy order_isr_review_read on public.order_isr_review for select to authenticated using (true);
revoke all on public.order_isr_review from anon, public;
grant select on public.order_isr_review to authenticated;
revoke all on sequence public.order_isr_review_id_seq from anon, public;

create or replace function public.fn_isr_review_save(
  p_order text, p_date date, p_verdict text, p_reason text default null,
  p_evidence jsonb default '{}'::jsonb, p_source text default 'manual')
returns bigint language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id bigint;
begin
  if auth.uid() is not null and public.fn_is_viewer() then
    raise exception 'Your role can look but not save' using errcode = 'P0001';
  end if;
  insert into public.order_isr_review (order_id, visit_date, verdict, reason, evidence, source, reviewed_by)
  values (btrim(p_order), p_date, p_verdict, p_reason, coalesce(p_evidence, '{}'::jsonb), coalesce(p_source, 'manual'),
          coalesce(auth.jwt() ->> 'email', 'system'))
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.fn_isr_review_save(text, date, text, text, jsonb, text) from anon, public;
grant execute on function public.fn_isr_review_save(text, date, text, text, jsonb, text) to authenticated, service_role;

-- The verdict. Always returns one row. Past visits (older than yesterday) are judged on the sheet and OMS only.
create or replace function public.fn_order_isr(p_order text, p_date date)
returns table (verdict text, basis text, confidence text, needs_review boolean, sheet_isr boolean, on_sheet boolean,
               oms_type text, oms_time text, prior_done integer, prior_last date, reviewed boolean)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_today date := (now() at time zone 'Asia/Dubai')::date;
  v_sheet_isr boolean := false; v_on_sheet boolean := false;
  v_oms text; v_oms_time text; v_prior int := 0; v_last date;
  v_rev record; v_verdict text; v_basis text; v_conf text; v_need boolean := false; v_reviewed boolean := false;
begin
  select coalesce(bool_or(s.status ilike 'issue resolution%'), false), count(*) > 0
    into v_sheet_isr, v_on_sheet
    from public.v_installation_schedule_live s
   where s.order_id = p_order and s.install_date = p_date;

  select (array_agg(k.task_type order by (k.task_type = 'REVISIT') desc))[1], max(k.start_local)
    into v_oms, v_oms_time
    from public.korners_task k
   where k.order_id = p_order and k.scheduled_date = p_date and coalesce(k.status, '') <> 'CANCELLED';

  select count(distinct j.day), max(j.day) into v_prior, v_last
    from public.punctuality_job j
   where j.order_id = p_order and j.day < p_date and j.outcome = 'Successful'
     and (exists (select 1 from public.installation_schedule s
                   where s.order_id = p_order and s.entry_type = 'installation' and s.install_date <= j.day)
          or exists (select 1 from public.korners_task k2
                      where k2.order_id = p_order and k2.task_type = 'INSTALLATION' and k2.scheduled_date <= j.day));

  select * into v_rev from public.order_isr_review r
   where r.order_id = p_order and (r.visit_date = p_date or r.visit_date is null)
   order by (r.visit_date is not null) desc, r.reviewed_at desc, r.id desc limit 1;

  if found then
    v_verdict := v_rev.verdict; v_conf := 'high'; v_reviewed := true;
    v_basis := 'Reviewed (' || v_rev.source || '): ' || coalesce(v_rev.reason, v_rev.verdict);
  elsif v_oms = 'REVISIT' then
    v_verdict := 'isr'; v_conf := 'high';
    v_basis := 'OMS revisit' || case when v_sheet_isr then ' + 3D sheet ISR' else '; 3D sheet does not mark it ISR' end;
  elsif v_sheet_isr and v_oms = 'INSTALLATION' then
    v_need := true; v_conf := 'medium';
    if v_prior > 0 then
      v_verdict := 'isr';
      v_basis := '3D sheet ISR; OMS says installation, but a visit was already completed on ' || v_last || ' (Tookan)';
    else
      v_verdict := 'new';
      v_basis := '3D sheet says ISR but OMS says installation and no earlier visit was completed: delayed first install';
    end if;
  elsif v_sheet_isr then
    v_verdict := 'isr';
    v_conf := case when v_prior > 0 then 'high' else 'medium' end;
    v_need := (v_prior = 0 and p_date >= v_today);
    v_basis := '3D sheet ISR (no OMS task that day)' || case when v_prior > 0 then '; earlier visit completed ' || v_last else '' end;
  elsif v_prior > 0 and p_date >= v_today - 1 and (v_oms = 'INSTALLATION' or v_on_sheet) then
    v_verdict := 'return_visit'; v_conf := 'medium'; v_need := true;
    v_basis := 'Typed installation, but a visit was already completed on ' || v_last || ' (Tookan): coming back to finish';
  elsif v_oms is null and not v_on_sheet then
    v_verdict := 'new'; v_conf := 'low'; v_basis := 'No 3D sheet row or OMS task that day';
  else
    v_verdict := 'new'; v_conf := 'high';
    v_basis := case when v_oms is not null and v_on_sheet then 'Installation on 3D sheet and OMS'
                    when v_oms is not null then 'OMS installation (not on the 3D sheet)'
                    else '3D sheet installation (no OMS task that day)' end;
  end if;

  return query select v_verdict, v_basis, v_conf, v_need, v_sheet_isr, v_on_sheet, v_oms, v_oms_time,
                      v_prior, v_last, v_reviewed;
end $$;
revoke all on function public.fn_order_isr(text, date) from anon, public;
grant execute on function public.fn_order_isr(text, date) to authenticated, service_role;

-- The flag every consumer uses instead of fn_issue_flag(status, time): Order | ISR | Return visit | Odd Time | Others.
create or replace function public.fn_order_flag(p_order text, p_date date, p_status text, p_time text)
returns text language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_base text := public.fn_issue_flag(p_status, p_time);
  v_today date := (now() at time zone 'Asia/Dubai')::date;
  v record; v_t text;
begin
  if p_order is null or p_date is null or p_date < v_today - 1 then return v_base; end if;
  if not coalesce((select e.enabled from public.isr_engine e where e.id = 1), false) then return v_base; end if;
  select * into v from public.fn_order_isr(p_order, p_date);
  if v.verdict = 'isr' then return 'ISR';
  elsif v.verdict = 'return_visit' then return 'Return visit';
  elsif v.verdict = 'new' then
    if v_base = 'ISR' then v_t := p_time;                                   -- sheet said ISR, evidence says new order
    elsif v_base = 'Others' and nullif(btrim(coalesce(p_status, '')), '') is null and v.oms_type = 'INSTALLATION'
      then v_t := coalesce(p_time, v.oms_time);                              -- on OMS, missing from the 3D sheet
    else return v_base;
    end if;
    return case when v_t ~ '^[0-9]{2}:[0-9]{2}$' and v_t::time >= time '09:00' and v_t::time <= time '19:00'
                then 'Order' else 'Odd Time' end;
  end if;
  return v_base;
end $$;
revoke all on function public.fn_order_flag(text, date, text, text) from anon, public;
grant execute on function public.fn_order_flag(text, date, text, text) to authenticated, service_role;

-- Listing: every visit on the sheet, in OMS or reviewed in the last 14 days and the next weeks, old flag beside new verdict.
create or replace view public.v_order_isr with (security_invoker = true) as
with keys as (
  select s.order_id, s.install_date as visit_date from public.v_installation_schedule_live s
   where s.order_id is not null and s.install_date >= (now() at time zone 'Asia/Dubai')::date - 14
  union
  select k.order_id, k.scheduled_date from public.korners_task k
   where k.order_id is not null and coalesce(k.status, '') <> 'CANCELLED'
     and k.scheduled_date >= (now() at time zone 'Asia/Dubai')::date - 14
  union
  select r.order_id, r.visit_date from public.order_isr_review r
   where r.visit_date >= (now() at time zone 'Asia/Dubai')::date - 14
)
select k.order_id, k.visit_date,
       coalesce(sh.city, ko.city) as city,
       coalesce(sh.customer_name, ko.customer_name) as customer_name,
       coalesce(sh.install_time, ko.start_local) as visit_time,
       v.verdict, v.basis, v.confidence, v.needs_review, v.reviewed,
       v.sheet_isr, v.on_sheet, v.oms_type, v.prior_done, v.prior_last,
       case when v.sheet_isr then 'ISR' else 'not ISR' end as sheet_says
  from keys k
  cross join lateral public.fn_order_isr(k.order_id, k.visit_date) v
  left join lateral (select s.city, s.customer_name, s.install_time from public.v_installation_schedule_live s
                      where s.order_id = k.order_id and s.install_date = k.visit_date
                      order by (s.status ilike 'issue resolution%') desc, s.synced_at desc limit 1) sh on true
  left join lateral (select t.city, t.customer_name, t.start_local from public.korners_task t
                      where t.order_id = k.order_id and t.scheduled_date = k.visit_date
                        and coalesce(t.status, '') <> 'CANCELLED' limit 1) ko on true;
grant select on public.v_order_isr to authenticated, service_role;
revoke all on public.v_order_isr from anon, public;
