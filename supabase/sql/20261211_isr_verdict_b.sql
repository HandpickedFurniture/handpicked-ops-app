-- 11 Dec 2026 (user): Part B of the ISR verdict engine - the consumers. APPLIED live the same day, then the engine
-- was switched on (update public.isr_engine set enabled = true where id = 1). Part A = 20261211_isr_verdict_a.sql.
-- Kill switch: update public.isr_engine set enabled = false  (every consumer falls back to fn_issue_flag).
--
-- What now reads the verdict (fn_order_flag / fn_order_isr):
--   v_ops_order_roster.issue_flag  -> roster, reports, Management dashboard, fabric alerts, v_mgmt_order_value,
--                                     fn_mgmt_fabric, planning one-pager, 3D fabric-sheet sync
--   v_mgmt_schedule_rows           -> v_mgmt_daily, 07:00 OWL message; also adds OMS-scheduled curtain installs the 3D
--                                     sheet has no row for that day (non-FLOORZ)
--   fn_sched_day_raw_korners       -> Step scheduler on a Korners day (entry_type, isr_src + visit_kind, isr_basis,
--                                     isr_confidence, isr_needs_review)
--   fn_sched_candidates            -> 3D-sheet scheduler path and fn_sched_day_raw (daily 18:30 build, agent day plan)
-- New flag value 'Return visit' (typed installation, crew already did a completed visit, comes back to finish).
-- It is not 'Order', so OWL / order value / fabric-sheet sync do not count it as a new order; the scheduler plans it as
-- a normal timed installation (visit_kind = 'return_visit').
-- Not switched: ingestion-agent schedule_sync.issue_flag (the 18:00 picture mirrors the 3D sheet on purpose).

-- Indexes the verdict needs (it runs once per roster row inside the planning horizon).
create index if not exists punctuality_job_order on public.punctuality_job (order_id, day);
create index if not exists installation_schedule_city_synced on public.installation_schedule (city, synced_at desc);

-- 1. Roster: swap the one flag expression inside the view definition (text patch; fails loudly if it moved).
do $$
declare v text;
begin
  v := pg_get_viewdef('public.v_ops_order_roster'::regclass, false);
  if position('fn_issue_flag(s.sheet_status, s.sheet_install_time) AS issue_flag' in v) = 0 then
    raise exception 'roster pattern not found';
  end if;
  v := replace(v, 'fn_issue_flag(s.sheet_status, s.sheet_install_time) AS issue_flag',
    'fn_order_flag(o.order_id, COALESCE(s.sheet_install_date, o.installation_date), s.sheet_status, s.sheet_install_time) AS issue_flag');
  v := regexp_replace(v, ';\s*$', '');
  execute 'create or replace view public.v_ops_order_roster as ' || v;
end $$;

-- 2. v_mgmt_schedule_rows: fn_order_flag + OMS-only rows. The CTE `live` must stay referenced ONCE (a second reference
--    materialises it and loses the install_date pushdown: 72 ms became 5.9 s).
-- (full definition applied live; see the git history of this file for the text - keep `live` single-reference)
--   allrows = live UNION ALL korners_task INSTALLATION rows (not cancelled, engine on, no sheet row that day,
--             team not FLOORZ, or team-less with PO lines)
--   issue_flag = fn_order_flag(l.order_id, l.install_date, l.sheet_status, l.install_time)

-- 3. Scheduler functions: see the live definitions of fn_sched_day_raw_korners(date) and fn_sched_candidates(date, bigint).
--    Pattern: `eng` CTE (engine on?), lateral fn_order_isr(order, date) iv, entry_type = 'issue_resolution' only when
--    iv.verdict = 'isr', isr_src = both | korners | sheet | review, plus visit_kind / isr_basis / isr_confidence /
--    isr_needs_review columns in the stepper JSON rows. fn_sched_candidates dedupes by (order, effective type).

-- 4. Reviews written on 11 Dec 2026 from the Slack + Tookan research for Sat 12 Dec:
--    ISR: 75421, 76283, 81089, 82963 | new: 69382, 70732 (delayed first installs), 83509 (5 Dec Tookan visit was a tech
--    visit) | return_visit: 83519, 83807.
