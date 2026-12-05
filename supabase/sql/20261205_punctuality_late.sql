-- Punctuality exceptions (5 Dec 2026, user): one row per counted task that arrived more than 30 min late,
-- with the order's customer, for the list at the bottom of #/punctuality. APPLIED.
create or replace view public.v_punctuality_late with (security_invoker = true) as
select p.source, p.vertical, p.city, p.day, p.fleet_id, p.team, p.job_id, p.order_id, p.slot, j.arrived,
       p.minutes_late, p.outcome, p.counted, p.p60, p.first_order, o.customer_name, o.client_address
  from public.v_punctuality p
  join public.punctuality_job j on j.source = p.source and j.job_id = p.job_id
  left join lateral (select l.customer_name, l.client_address from public.order_lines_final l
                      where l.order_id = p.order_id order by l.line_no limit 1) o on true
 where p.counted and p.minutes_late > 30;
revoke all on public.v_punctuality_late from anon;
grant select on public.v_punctuality_late to authenticated;
