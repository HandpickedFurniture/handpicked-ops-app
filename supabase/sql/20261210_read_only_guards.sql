-- 10 Dec 2026: read-only guard on SECURITY DEFINER write functions that had no caller role check.
-- Viewer / prod_viewer / finance accounts (public.fn_is_viewer() = true) are refused with 42501.
-- ops, no-claims callers (pg_cron) and service_role are unaffected.
-- Only fn_exp_parse_all was genuinely unguarded; the other candidates already call fn_live_guard(),
-- hf.fn_hf_staff(), or are on the app's VIEWER_ALLOWED list.
CREATE OR REPLACE FUNCTION public.fn_exp_parse_all()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n integer;
begin
  if public.fn_is_viewer() then raise exception 'read-only account' using errcode = '42501'; end if;
  with p as (
    select e.wa_id, e.sender_phone, e.at, public.fn_exp_parse_statement(e.body) j
    from public.exp_message e where e.body is not null
  ), ins as (
    insert into public.exp_statement as s (wa_id, sender_phone, at, stmt_date, opening, topup, petrol,
      parking, salik, darb, food, car_wash, other, total_claimed, pending, closing_claimed, date_guessed)
    select wa_id, sender_phone, at,
      coalesce((j->>'stmt_date')::date, (at at time zone 'Asia/Dubai')::date),
      (j->>'opening')::numeric, (j->>'topup')::numeric, (j->>'petrol')::numeric, (j->>'parking')::numeric,
      (j->>'salik')::numeric, (j->>'darb')::numeric, (j->>'food')::numeric, (j->>'car_wash')::numeric,
      (j->>'other')::numeric, (j->>'total_claimed')::numeric, (j->>'pending')::numeric,
      (j->>'closing_claimed')::numeric, (j->>'stmt_date') is null
    from p where j is not null
    on conflict (wa_id) do update set
      stmt_date = excluded.stmt_date, opening = excluded.opening, topup = excluded.topup,
      petrol = excluded.petrol, parking = excluded.parking, salik = excluded.salik, darb = excluded.darb,
      food = excluded.food, car_wash = excluded.car_wash, other = excluded.other,
      total_claimed = excluded.total_claimed, pending = excluded.pending,
      closing_claimed = excluded.closing_claimed, date_guessed = excluded.date_guessed
    returning 1
  )
  select count(*) into n from ins;
  return n;
end $function$;
