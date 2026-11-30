-- Reverse Invoices: Kurtains' PO price vs our own price (30 Nov 2026, user).
--
-- "Compare the pricing as per the PDF PO received in email vs the amount as per our pricing, so
-- finance can compare before processing." Our price for a line is v_invoice_po_lines.amount - the
-- product catalog's price applied the way the order's billing already applies it (per metre of
-- adjusted width, per piece, roman blind stitching + fixing). That is the same number the Finance
-- screen and the management dashboard call the order's PO value / credits.
--
-- The comparison is a VIEW, so it is always current: a PO is checked the moment its row exists, and
-- re-checked automatically if the catalog or the order changes. Nothing has to run.
--
-- Lines are matched on line number: the PDF's "#" column, the Excel row and po_lines_raw.line_no
-- are the same numbering. Only the order's CURRENT version can be compared, because
-- order_lines_final holds only that one; an older PO of a revised order is marked 'superseded'.

-- ---------------------------------------------------------------- per line
create or replace view public.v_reverse_invoice_check with (security_invoker = true) as
-- LATERAL, so each PO line prices only its own order line (index lookups). A plain join to a
-- whole-table CTE re-priced every order in the database once per PO: 40 ms a PO, 16 s at 400 POs.
select l.id            as line_id,
       l.invoice_id,
       i.po_number,
       i.order_id,
       l.line_no,
       l.sku           as pdf_sku,
       l.product,
       l.window_name,
       l.unit          as pdf_unit,
       l.quantity      as pdf_qty,
       l.unit_cost     as pdf_unit_cost,
       l.amount        as pdf_amount,
       o.sku           as our_sku,
       o.commercial_name as our_product,
       o.pricing_type  as our_pricing,
       o.our_qty,
       o.price_per_unit as our_unit_cost,
       o.amount        as our_amount,
       round(coalesce(l.amount, 0) - coalesce(o.amount, 0), 2) as diff,
       case
         when c.v is null                                         then 'no_order'
         when i.version_no is distinct from c.v                   then 'superseded'
         when o.line_no is null                                   then 'no_line'
         when upper(btrim(coalesce(o.sku, ''))) <> upper(btrim(coalesce(l.sku, ''))) then 'sku_differs'
         when o.amount is null                                    then 'not_priced'
         when abs(coalesce(l.amount, 0) - o.amount) <= 0.05      then 'match'
         when coalesce(l.amount, 0) > o.amount                    then 'pdf_higher'
         else 'pdf_lower'
       end as check_status
  from public.reverse_invoice i
  join public.reverse_invoice_line l on l.invoice_id = i.id
  left join lateral (
    select max(f.version_no) as v from public.order_lines_final f where f.order_id = i.order_id
  ) c on true
  left join lateral (
    select o.line_no, o.commercial_name, o.pricing_type, o.price_per_unit, o.amount, f.sku,
           case when o.pricing_type = 'Price per adjusted width (in meters)'
                  then round(greatest(1, coalesce(f.adjusted_width_cm, 0) / 100 * coalesce(f.quantity, 1)), 3)
                when o.pricing_type in ('Price per quantity', 'Per visit', 'Per curtain')
                  then greatest(1, coalesce(f.quantity, 1))
           end as our_qty
      from public.v_invoice_po_lines o
      join public.order_lines_final f on f.order_id = o.order_id and f.line_no = o.line_no
     where o.order_id = i.order_id and o.line_no = l.line_no
     limit 1             -- one order line per PO line; also stops the planner flattening this into a whole-table hash join
  ) o on true;
revoke all on public.v_reverse_invoice_check from anon;
grant select on public.v_reverse_invoice_check to authenticated;

-- ---------------------------------------------------------------- per PO
-- Columns are only ADDED at the end, so create or replace keeps working for every reader.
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
         where l.invoice_id = i.id and coalesce(l.amount, 0) = 0)          as zero_lines,
       pc.our_total,
       case when pc.price_check in ('match', 'mismatch', 'not_priced')
            then round(coalesce(i.total_ex_vat, 0) - coalesce(pc.our_total, 0), 2) end as price_diff,
       pc.price_check,
       pc.price_issues
  from public.reverse_invoice i
  left join lateral (
    select
      -- our whole order, not only the lines the PDF has: a line we would bill that the PDF left out
      -- is exactly what this check is for
      max(t.our_total) as our_total,
      case
        when bool_or(k.check_status = 'no_order')   then 'no_order'
        when bool_or(k.check_status = 'superseded') then 'superseded'
        when bool_or(k.check_status in ('pdf_higher', 'pdf_lower', 'no_line', 'sku_differs'))
          or abs(coalesce(i.total_ex_vat, 0) - coalesce(max(t.our_total), 0)) > 0.05
          then 'mismatch'
        when bool_or(k.check_status = 'not_priced') then 'not_priced'
        when count(*) = 0 then null
        else 'match'
      end as price_check,
      count(*) filter (where k.check_status in ('pdf_higher', 'pdf_lower', 'no_line', 'sku_differs', 'not_priced')) as price_issues
    from public.v_reverse_invoice_check k
    cross join lateral (
      select round(sum(coalesce(o.amount, 0)), 2) as our_total
        from public.v_invoice_po_lines o where o.order_id = i.order_id
    ) t
    where k.invoice_id = i.id
  ) pc on true;
revoke all on public.v_reverse_invoice from anon;
grant select on public.v_reverse_invoice to authenticated;
