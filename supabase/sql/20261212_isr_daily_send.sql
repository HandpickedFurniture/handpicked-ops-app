-- 12 Dec 2026 (user): the daily ISR WhatsApp lists must arrive at 10 am, and on Saturday they are for Monday.
-- APPLIED live the same day. Why cloud: the desktop task only runs while the Claude app is open; on 12 Dec it ran at
-- 13:46 because the app was closed at 10:12.
--
--   fn_isr_daily_send(source, dry)   composes the Dubai + Abu Dhabi lists from v_order_isr (+ latest review text,
--                                    Tookan history, production state) and sends them by Whapi to the user's number.
--                                    Target = tomorrow, except Saturday = Monday. postgres + service_role only.
--   (same day, user) NOTHING IS SENT ON SUNDAY: the function returns 'skipped' on a Sunday (unless dry), and both
--   schedules run Monday to Saturday only.
--   isr_daily_send                   one row per message sent (sent_on, target_date, source, city, request_id)
--   cron 'handpicked-isr-daily-send' '0 6 * * *' UTC = 10:00 Dubai: fn_isr_daily_send('cloud'); skips if anything
--                                    was already sent today
--   desktop task daily-isr-check-whatsapp (about 09:30): reads Slack, saves reviews, calls ('desktop'); if it runs
--                                    after the cloud send it only sends an 'UPDATE with Slack notes'
-- Stop the 10:00 send: select cron.unschedule('handpicked-isr-daily-send');
-- The function body is the live definition: select pg_get_functiondef('public.fn_isr_daily_send(text,boolean)'::regprocedure);

create table if not exists public.isr_daily_send (
  id bigserial primary key,
  sent_at timestamptz not null default now(),
  sent_on date not null,
  target_date date not null,
  source text not null,
  city text not null,
  request_id bigint
);
alter table public.isr_daily_send enable row level security;
revoke all on public.isr_daily_send from anon, public;
grant all on public.isr_daily_send to service_role;

select cron.schedule('handpicked-isr-daily-send', '0 6 * * 1-6', $$select public.fn_isr_daily_send('cloud')$$);
