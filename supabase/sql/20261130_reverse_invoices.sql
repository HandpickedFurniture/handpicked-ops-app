-- Reverse Invoices (30 Nov 2026, user).
--
-- From 30 Nov 2026 Kurtains send every PO as an email with a priced "Contractor Purchase Order" PDF
-- (unit costs, cost without VAT, total). Finance bills Kurtains from those, so each PO PDF is one
-- reverse invoice. The ingestion agent (ingestion-agent/reverse_invoice.py, every 5 minutes) reads
-- the PDF of every new-format PO it has imported and writes one reverse_invoice row plus its lines.
-- The PDF itself is in Google Drive "HI/Kurtains PO" as <order>_<PO>_v<n>.pdf (agent.save_po_pdf).
--
-- Finance works the list on the app's Reverse Invoices screen: filter, export to Excel, and set a
-- status on many rows at once (new / processed / review / on hold / cancelled). Status changes go
-- through fn_rinv_set_status only, which records who and when, and keeps a history.
--
-- Who may change a status: 'ops' and the new 'finance' role. 'finance' is read-only everywhere else,
-- because fn_is_viewer() tests role <> 'ops' and every other write policy reads it.

-- ---------------------------------------------------------------- role
alter table public.app_roles drop constraint if exists app_roles_role_check;
alter table public.app_roles add constraint app_roles_role_check
  check (role = any (array['ops', 'viewer', 'prod_viewer', 'finance']));

-- ---------------------------------------------------------------- tables
create table if not exists public.reverse_invoice (
  id                     bigserial primary key,
  po_number              text not null unique,       -- our po_lines_raw.po_number (PO-CON-2026-1431, or -R2 on a changed resend)
  kurtains_po            text,                       -- the PO number printed on the PDF
  kurtains_order         text,                       -- ORD-2026-00539 from the subject
  order_id               text not null,              -- WC Order ID
  version_no             int,                        -- the order's version this PO imported as
  po_seq                 int,                        -- n in <order>_<PO>_v<n>.pdf (1st PO of the order = 1)
  po_date                date,
  currency               text default 'AED',
  production_supplier    text,
  installation_supplier  text,
  business               text not null default 'curtains',
  customer_name          text,
  customer_phone         text,
  install_site           text,
  city                   text,
  install_date           date,
  install_slot           text,
  total_ex_vat           numeric(12,2),
  lines_total            numeric(12,2),
  line_count             int,
  parse_ok               boolean not null default true,
  parse_note             text,
  drive_file_id          text,
  drive_file_name        text,
  storage_path           text,
  email_message_id       text,
  email_subject          text,
  email_at               timestamptz,
  status                 text not null default 'new'
                         check (status in ('new', 'processed', 'review', 'on_hold', 'cancelled')),
  status_note            text,
  status_by              text,
  status_at              timestamptz,
  finance_ref            text,                       -- finance's own invoice number, typed on the screen
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);
create index if not exists reverse_invoice_order_idx on public.reverse_invoice (order_id);
create index if not exists reverse_invoice_status_idx on public.reverse_invoice (status);

create table if not exists public.reverse_invoice_line (
  id            bigserial primary key,
  invoice_id    bigint not null references public.reverse_invoice (id) on delete cascade,
  line_no       int not null,
  sku           text,
  product       text,
  window_name   text,
  details       text,
  unit          text,
  quantity      numeric(12,3),
  unit_cost     numeric(12,2),
  amount        numeric(12,2),
  unique (invoice_id, line_no)
);

create table if not exists public.reverse_invoice_event (
  id           bigserial primary key,
  invoice_id   bigint not null references public.reverse_invoice (id) on delete cascade,
  from_status  text,
  to_status    text,
  note         text,
  by_email     text,
  at           timestamptz not null default now()
);
create index if not exists reverse_invoice_event_inv_idx on public.reverse_invoice_event (invoice_id, at desc);

-- Read for every signed-in person; NO direct writes from the app (the agent writes with the service
-- role, people write through the functions below).
do $$
declare t text;
begin
  foreach t in array array['reverse_invoice', 'reverse_invoice_line', 'reverse_invoice_event'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists p_read_all on public.%I', t);
    execute format('create policy p_read_all on public.%I for select to authenticated using (true)', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- view
create or replace view public.v_reverse_invoice with (security_invoker = true) as
select i.*,
       i.po_seq = max(i.po_seq) over (partition by i.order_id)              as is_latest,
       count(*) over (partition by i.order_id)                              as po_count,
       round(coalesce(i.total_ex_vat, 0) * 0.05, 2)                          as vat_5,
       round(coalesce(i.total_ex_vat, 0) * 1.05, 2)                          as total_inc_vat,
       case when i.drive_file_id is not null
            then 'https://drive.google.com/file/d/' || i.drive_file_id || '/view' end as pdf_url,
       (select string_agg(distinct l.sku, ', ' order by l.sku) from public.reverse_invoice_line l
         where l.invoice_id = i.id)                                         as skus,
       (select count(*) from public.reverse_invoice_line l
         where l.invoice_id = i.id and coalesce(l.amount, 0) = 0)          as zero_lines
  from public.reverse_invoice i;
revoke all on public.v_reverse_invoice from anon;
grant select on public.v_reverse_invoice to authenticated;

-- ---------------------------------------------------------------- writes
create or replace function public.fn_rinv_guard()
returns text language plpgsql stable security definer set search_path = public, pg_temp as $$
declare r text;
begin
  select role into r from public.app_roles where user_id = auth.uid();
  -- a missing row means ops, as everywhere else in the app
  if coalesce(r, 'ops') not in ('ops', 'finance') then
    raise exception 'Only finance or full-access accounts can change reverse invoices' using errcode = 'P0001';
  end if;
  return coalesce(nullif(auth.jwt() ->> 'email', ''), 'unknown');
end $$;

-- Bulk status change. p_note is optional and replaces the rows' note only when given.
create or replace function public.fn_rinv_set_status(p_ids bigint[], p_status text, p_note text default null)
returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare who text := public.fn_rinv_guard(); n int;
begin
  if p_status not in ('new', 'processed', 'review', 'on_hold', 'cancelled') then
    raise exception 'Unknown status %', p_status using errcode = 'P0001';
  end if;
  insert into public.reverse_invoice_event (invoice_id, from_status, to_status, note, by_email)
  select id, status, p_status, nullif(btrim(coalesce(p_note, '')), ''), who
    from public.reverse_invoice where id = any (p_ids) and status is distinct from p_status;
  update public.reverse_invoice
     set status = p_status,
         status_note = coalesce(nullif(btrim(coalesce(p_note, '')), ''), status_note),
         status_by = who, status_at = now(), updated_at = now()
   where id = any (p_ids);
  get diagnostics n = row_count;
  return n;
end $$;

-- Finance's own reference (their invoice number) and a free note on one row.
create or replace function public.fn_rinv_set_ref(p_id bigint, p_ref text, p_note text default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare who text := public.fn_rinv_guard();
begin
  update public.reverse_invoice
     set finance_ref = nullif(btrim(coalesce(p_ref, '')), ''),
         status_note = case when p_note is null then status_note else nullif(btrim(p_note), '') end,
         updated_at = now()
   where id = p_id;
  insert into public.reverse_invoice_event (invoice_id, from_status, to_status, note, by_email)
  select id, status, status, 'ref: ' || coalesce(finance_ref, '(cleared)'), who from public.reverse_invoice where id = p_id;
end $$;

revoke all on function public.fn_rinv_guard(), public.fn_rinv_set_status(bigint[], text, text),
  public.fn_rinv_set_ref(bigint, text, text) from public, anon;
grant execute on function public.fn_rinv_guard(), public.fn_rinv_set_status(bigint[], text, text),
  public.fn_rinv_set_ref(bigint, text, text) to authenticated;
