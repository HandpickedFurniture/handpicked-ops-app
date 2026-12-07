-- Korners OMS as a schedule source for the Step scheduler (user, 7 Dec 2026).
--
-- Kurtains plan installations in their own OMS, Korners (https://oms.kurtains.app). The stepper can now take
-- the day from it instead of the 3D sheet, three ways (the toggle in #/stepper):
--   korners_teams  orders, times AND team assignments as Korners has them (the plan starts pre-filled)
--   korners        orders and times from Korners; the stepper assigns teams as it always has
--   3d             the 3D sheet, exactly as before (fn_sched_day_raw, untouched)
-- In every mode the plan stays fully editable.
--
-- Korners has no API key: the edge function korners-sync signs in with the account in the Edge Function
-- secrets KORNERS_EMAIL / KORNERS_PASSWORD (set by the user in the Supabase dashboard; never in this repo),
-- reads /api/teams and /api/tasks for a date window and writes the two tables below. Only the service role
-- writes them; signed-in staff read them.
--
-- Floorz teams (vertical FLOORZ) are stored but never shown in the stepper (user, 7 Dec 2026: curtain teams
-- only; floors get their own module later).

create table if not exists public.korners_team (
  id text primary key,
  name text not null,                 -- as Korners has it: 'Handpicked · Dubai - Team 1'
  label text not null,                -- what the grid shows as the team: 'Dubai - Team 1'
  supplier text,                      -- the grid's second line: 'Handpicked'
  vertical text,                      -- KURTAINS | FLOORZ
  city text,
  team_no integer,                    -- N from 'Team N'
  active boolean not null default true,
  starting_time text, end_time text,
  capacity_min integer,
  synced_at timestamptz not null default now()
);

create table if not exists public.korners_task (
  id text primary key,
  number text,                        -- TSK-2026-01629
  task_type text,                     -- INSTALLATION | REVISIT
  status text,                        -- SCHEDULED, ACKNOWLEDGED, IN_PROGRESS, COMPLETED, FAILED, CANCELLED, SCHEDULING_OUTSTANDING
  order_id text,                      -- Korners' woocommerceOrderId = our order_id
  order_ref text,                     -- ORD-2026-11731
  city text,
  team_id text,
  scheduled_date date,
  start_local text, end_local text,   -- HH:MM, Asia/Dubai
  est_min integer,
  schedule_held boolean, items_held boolean, is_issue boolean,
  customer_name text, phone text, address text, notes text,
  synced_at timestamptz not null default now()
);
create index if not exists korners_task_day on public.korners_task(scheduled_date);
create index if not exists korners_task_order on public.korners_task(order_id);

alter table public.korners_team enable row level security;
alter table public.korners_task enable row level security;
revoke all on public.korners_team, public.korners_task from anon;
grant select on public.korners_team, public.korners_task to authenticated;
drop policy if exists korners_team_read on public.korners_team;
create policy korners_team_read on public.korners_team for select to authenticated using (true);
drop policy if exists korners_task_read on public.korners_task;
create policy korners_task_read on public.korners_task for select to authenticated using (true);

-- the same shape as fn_sched_day_raw (rows + lines), so the stepper's buildDay reads it unchanged, plus
-- the Korners teams of the day and each row's Korners team
create or replace function public.fn_sched_day_raw_korners(p_date date)
returns jsonb
language sql
stable
set search_path = public
as $fn$
with kt as (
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
s as (
  select k.order_id, k.city, k.customer_name, p_date as install_date,
         case when k.start_local is not null then k.start_local || ':00' end as install_time,
         case when k.task_type = 'REVISIT' then 'issue_resolution' else 'installation' end as entry_type,
         k.status, k.address, k.notes, null::numeric as pin_lat, null::numeric as pin_lng, k.phone,
         (k.start_local is null) as time_unscheduled, k.synced_at, k.est_min as sheet_duration_min,
         r.lat, r.lng, r.community, r.property_type, r.confidence, r.anomaly_reason,
         public.fn_sched_is_emaar(k.address) as emaar_db,
         k.team_id as korners_team_id, k.team_label as korners_team, k.team_no as korners_team_no,
         k.number as korners_task, k.order_ref, k.status as korners_status, k.end_local as korners_end
  from kt k
  cross join lateral public.fn_sched_resolve_location(k.address, k.city, null, null) r
)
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
