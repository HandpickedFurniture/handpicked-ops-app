-- Step scheduler, 9 Dec 2026 (user).
--
-- 1. ISR marking when Korners is the source. Korners does not show that a visit is an issue resolution (only
--    some REVISIT tasks are), so the day's Korners rows are checked against the 3D sheet the old way: the
--    sheet's row for the same order + date with entry_type 'issue_resolution' and status 'Issue resolution
--    scheduled' makes the visit an ISR (held, flat ISR time, exactly as in the 3D-sheet mode). The sheet's ISR
--    rows that Korners does not have at all that day are added as held rows ('sheet_only') so they are not lost.
--    Sheet rows whose entry_type says ISR but whose status is still 'Material ordered' / 'Order Cancelled'
--    (a stale supplier-2 date) are NOT taken as ISR.
--    New columns on every row: isr_src (korners | sheet | both | sheet_only), sheet_issue, sheet_status.
--
-- 2. fn_order_site_visits(orders, before): who went to the site before the given day. Tookan arrivals
--    (punctuality_job) say which team really visited; Korners tasks that were completed / failed and the
--    WhatsApp Team-group posts (exp_team_stop) fill in when Tookan has no row for that order and day. The people
--    in the team that day come from the WhatsApp group names (exp_team_day), split into technicians and drivers
--    where the roster (team_members) knows them.

create or replace function public.fn_sched_day_raw_korners(p_date date)
returns jsonb
language sql
stable
set search_path = public
as $fn$
with sh as (
  select v.* from public.v_installation_schedule_live v
  where v.install_date = p_date
    and v.entry_type = 'issue_resolution'
    and v.status ilike 'issue resolution%'
    and v.order_id is not null
),
kt as (
  select t.*, tm.label as team_label, tm.team_no, tm.vertical as team_vertical
  from public.korners_task t
  left join public.korners_team tm on tm.id = t.team_id
  where t.scheduled_date = p_date
    and coalesce(t.status, '') <> 'CANCELLED'
    and coalesce(tm.vertical, '') <> 'FLOORZ'
    and t.order_id is not null
    -- no team: keep it only when it is one of our curtain orders (a Floorz job has no team to tell us)
    and (t.team_id is not null or exists (select 1 from public.order_lines_final l where l.order_id = t.order_id))
),
sk as (
  select k.order_id, k.city, k.customer_name, p_date as install_date,
         case when k.start_local is not null then k.start_local || ':00' end as install_time,
         -- ISR when Korners says REVISIT, or when the 3D sheet calls this order's visit that day an ISR (and Korners
         -- has no REVISIT for it that day, which then carries the ISR itself)
         case when k.task_type = 'REVISIT'
                or (exists (select 1 from sh where sh.order_id = k.order_id)
                    and not exists (select 1 from kt k2 where k2.order_id = k.order_id and k2.task_type = 'REVISIT'))
              then 'issue_resolution' else 'installation' end as entry_type,
         k.status, k.address, k.notes, null::numeric as pin_lat, null::numeric as pin_lng, k.phone,
         (k.start_local is null) as time_unscheduled, k.synced_at, k.est_min as sheet_duration_min,
         r.lat, r.lng, r.community, r.property_type, r.confidence, r.anomaly_reason,
         public.fn_sched_is_emaar(k.address) as emaar_db,
         k.team_id as korners_team_id, k.team_label as korners_team, k.team_no as korners_team_no,
         k.number as korners_task, k.order_ref, k.status as korners_status, k.end_local as korners_end,
         case when k.task_type = 'REVISIT' and exists (select 1 from sh where sh.order_id = k.order_id) then 'both'
              when k.task_type = 'REVISIT' then 'korners'
              when exists (select 1 from sh where sh.order_id = k.order_id)
                   and not exists (select 1 from kt k2 where k2.order_id = k.order_id and k2.task_type = 'REVISIT') then 'sheet'
         end as isr_src,
         (select left(coalesce(sh.raw_row->>'issue', sh.notes, ''), 400) from sh where sh.order_id = k.order_id limit 1) as sheet_issue,
         (select sh.status from sh where sh.order_id = k.order_id limit 1) as sheet_status
  from kt k
  cross join lateral public.fn_sched_resolve_location(k.address, k.city, null, null) r
),
-- the sheet's ISR rows Korners does not have for this day at all
so as (
  select h.order_id, h.city, h.customer_name, p_date as install_date,
         case when h.install_time is not null then left(h.install_time, 5) || ':00' end as install_time,
         'issue_resolution'::text as entry_type,
         h.status, h.address, h.notes, h.pin_lat, h.pin_lng, h.client_phone_e164 as phone,
         coalesce(h.time_unscheduled, h.install_time is null) as time_unscheduled, h.synced_at, h.sheet_duration_min,
         r.lat, r.lng, r.community, r.property_type, r.confidence, r.anomaly_reason,
         public.fn_sched_is_emaar(h.address) as emaar_db,
         null::text as korners_team_id, null::text as korners_team, null::integer as korners_team_no,
         null::text as korners_task, null::text as order_ref, null::text as korners_status, null::text as korners_end,
         'sheet_only'::text as isr_src,
         left(coalesce(h.raw_row->>'issue', h.notes, ''), 400) as sheet_issue,
         h.status as sheet_status
  from sh h
  cross join lateral public.fn_sched_resolve_location(h.address, h.city, h.pin_lat, h.pin_lng) r
  where not exists (select 1 from public.korners_task kk where kk.order_id = h.order_id and kk.scheduled_date = p_date)
),
s as (select * from sk union all select * from so)
select jsonb_build_object(
  'date', p_date,
  'source', 'korners',
  'synced_at', (select max(synced_at) from public.korners_task where scheduled_date = p_date),
  'rows', coalesce((select jsonb_agg(to_jsonb(s) order by s.city, s.install_time nulls last, s.korners_team_no) from s), '[]'::jsonb),
  'teams', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'label', label, 'supplier', supplier, 'city', city,
      'team_no', team_no, 'start', starting_time, 'end', end_time) order by city, team_no)
    from public.korners_team where active and coalesce(vertical, '') <> 'FLOORZ'), '[]'::jsonb),
  'lines', coalesce((select jsonb_agg(jsonb_build_object(
      'order_id', l.order_id, 'version_no', l.version_no, 'line_no', l.line_no, 'window_name', l.window_name,
      'commercial_name', l.commercial_name, 'product_name', l.product_name, 'quantity', l.quantity,
      'w', l.adjusted_width_cm, 'h', greatest(l.adjusted_height_cm, l.height_left_cm, l.height_middle_cm, l.height_right_cm),
      'lay', l.number_of_layers, 'curtain_type', l.curtain_type,
      'pelmet', l.pelmet, 'bend', l.bend, 'motor', l.motor, 'scaffolding', l.scaffolding, 'rm', l.remove_flag,
      'oc', l.owl_curtains, 'ob', l.owl_blinds, 'wc', l.window_count,
      'cmt', left(coalesce(l.optional_comment, ''), 300)) order by l.order_id, l.line_no)
    from public.order_lines_final l where l.order_id in (select order_id from s)), '[]'::jsonb)
);
$fn$;
revoke all on function public.fn_sched_day_raw_korners(date) from public, anon;
grant execute on function public.fn_sched_day_raw_korners(date) to authenticated, service_role;


-- who visited the site before p_before: {order_id: [{day, team_no, outcome, first_visit, src, members[], technicians[], drivers[]}]}
create or replace function public.fn_order_site_visits(p_orders text[], p_before date)
returns jsonb
language sql
stable
set search_path = public
as $fn$
with tj as (
  select order_id, day, nullif(regexp_replace(coalesce(team, ''), '\D', '', 'g'), '')::int as team_no, outcome, first_visit
  from public.punctuality_job
  where order_id = any(p_orders) and day < p_before
),
cand as (
  -- Tookan: the team that really went (arrived / failed / started)
  select order_id, day, team_no, outcome, (first_visit = 'yes') as first_visit, 1 as pri, 'tookan'::text as src
  from tj where outcome in ('Successful', 'Failed', 'Arrived', 'Started') and team_no is not null
  union all
  -- Korners: tasks that were done or tried
  select k.order_id, k.scheduled_date, tm.team_no, k.status, null::boolean, 2, 'korners'
  from public.korners_task k join public.korners_team tm on tm.id = k.team_id
  where k.order_id = any(p_orders) and k.scheduled_date < p_before
    and k.status in ('COMPLETED', 'FAILED', 'IN_PROGRESS') and tm.team_no is not null
  union all
  -- WhatsApp Team-group posts: only where Tookan has nothing at all for that order and day (it was only planned)
  select s.order_id, s.day, d.team_no, null, null::boolean, 3, 'whatsapp'
  from public.exp_team_stop s
  join public.exp_team_day d on d.day = s.day and d.group_id = s.group_id
  where s.order_id = any(p_orders) and s.day < p_before and d.team_no is not null
    and not exists (select 1 from tj where tj.order_id = s.order_id and tj.day = s.day)
),
best as (
  select c.* from cand c
  where c.pri = (select min(c2.pri) from cand c2 where c2.order_id = c.order_id and c2.day = c.day)
),
g as (
  select order_id, day, team_no,
         (array_agg(outcome) filter (where outcome is not null))[1] as outcome,
         coalesce(bool_or(first_visit), false) as first_visit,
         min(src) as src
  from best group by order_id, day, team_no
),
m as (
  select g.*,
         coalesce((select array_agg(distinct x) from public.exp_team_day d cross join lateral unnest(d.members) x
                   where d.day = g.day and d.team_no = g.team_no), '{}') as members
  from g
),
role as (
  select m.order_id, m.day, m.team_no, x as person,
         (select tm.role from public.team_members tm
           where lower(coalesce(tm.display_name, tm.name)) = lower(x) or lower(tm.name) like lower(split_part(x, ' ', 1)) || '%'
           order by (lower(coalesce(tm.display_name, tm.name)) = lower(x)) desc limit 1) as role
  from m cross join lateral unnest(m.members) x
)
select coalesce(jsonb_object_agg(o.order_id, o.visits), '{}'::jsonb)
from (
  select m.order_id,
         (select jsonb_agg(v order by v->>'day' desc)
            from (select jsonb_build_object('day', m2.day, 'team_no', m2.team_no, 'outcome', m2.outcome,
                    'first_visit', m2.first_visit, 'src', m2.src, 'members', to_jsonb(m2.members),
                    'technicians', coalesce((select jsonb_agg(r.person) from role r where r.order_id = m2.order_id and r.day = m2.day and r.team_no = m2.team_no and r.role = 'technician'), '[]'::jsonb),
                    'drivers', coalesce((select jsonb_agg(r.person) from role r where r.order_id = m2.order_id and r.day = m2.day and r.team_no = m2.team_no and (r.role = 'driver' or r.person ilike '%driver%')), '[]'::jsonb)
                  ) as v
                  from m m2 where m2.order_id = m.order_id order by m2.day desc limit 4) z) as visits
  from m group by m.order_id
) o;
$fn$;
revoke all on function public.fn_order_site_visits(text[], date) from public, anon;
grant execute on function public.fn_order_site_visits(text[], date) to authenticated, service_role;
