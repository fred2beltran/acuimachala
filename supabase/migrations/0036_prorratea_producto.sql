-- 0036: casilla «Prorratea» en las cuentas contables por producto (Administración › Cuentas contables).
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0035. No borra datos y se puede repetir.
--
-- prorratea: marca los productos cuyo costo no va directo a una piscina. En el descargo de bodega esos
-- productos se pueden registrar sin piscina: salen de la bodega y van al diario sin centro de costo
-- (Debe cuenta débito del producto, sin centro / Haber cuenta crédito). No se cargan a ninguna corrida.
-- Se puede editar en la pantalla y cargar desde el Excel (columna opcional «prorratea»: si, no o vacío;
-- vacío deja lo que ya tenía el producto).

alter table public.product_accounts add column if not exists prorratea boolean not null default false;

-- Carga desde Excel: igual que en 0023, ahora con la columna opcional prorratea.
create or replace function public.import_product_accounts(cid uuid, rows jsonb, replace_all boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare n_new int; n_upd int; n_del int := 0;
begin
  if not public.is_admin(cid) then
    raise exception 'Solo la administración puede cargar cuentas contables' using errcode = '42501';
  end if;
  drop table if exists _pa;
  create temp table _pa on commit drop as
    select btrim(r.product_code) as product_code, nullif(btrim(r.product_name), '') as product_name,
           coalesce(nullif(r.movement, ''), 'todos') as movement,
           btrim(r.debit_account) as debit_account, nullif(btrim(r.debit_name), '') as debit_name,
           btrim(r.credit_account) as credit_account, nullif(btrim(r.credit_name), '') as credit_name,
           r.prorratea
    from jsonb_to_recordset(rows) as r(product_code text, product_name text, movement text,
                                       debit_account text, debit_name text, credit_account text, credit_name text,
                                       prorratea boolean);
  select count(*) into n_new from _pa t
   where not exists (select 1 from public.product_accounts a where a.company_id = cid and a.product_code = t.product_code and a.movement = t.movement);
  n_upd := (select count(*) from _pa) - n_new;
  if replace_all then
    delete from public.product_accounts a where a.company_id = cid
      and not exists (select 1 from _pa t where t.product_code = a.product_code and t.movement = a.movement);
    get diagnostics n_del = row_count;
  end if;
  -- prorratea vacío en el archivo: los nuevos quedan en false y los existentes conservan su valor.
  update public.product_accounts a set
      product_name = coalesce(t.product_name, a.product_name),
      debit_account = t.debit_account, debit_name = t.debit_name,
      credit_account = t.credit_account, credit_name = t.credit_name,
      prorratea = coalesce(t.prorratea, a.prorratea),
      updated_at = now(), updated_by = auth.uid()
    from _pa t
   where a.company_id = cid and a.product_code = t.product_code and a.movement = t.movement;
  insert into public.product_accounts (company_id, product_code, product_name, movement, debit_account, debit_name, credit_account, credit_name, prorratea)
    select cid, t.product_code, t.product_name, t.movement, t.debit_account, t.debit_name, t.credit_account, t.credit_name, coalesce(t.prorratea, false)
      from _pa t
     where not exists (select 1 from public.product_accounts a where a.company_id = cid and a.product_code = t.product_code and a.movement = t.movement);
  return jsonb_build_object('nuevas', n_new, 'actualizadas', n_upd, 'borradas', n_del);
end $$;
revoke all on function public.import_product_accounts(uuid, jsonb, boolean) from public;
grant execute on function public.import_product_accounts(uuid, jsonb, boolean) to authenticated;

-- Descargo de bodega: un producto con prorratea se puede grabar sin piscina (sin centro de costo).
-- Igual que en 0029, salvo: la línea sin piscina se acepta si el producto se prorratea; no crea registro de
-- alimento ni costo en una corrida; sí descuenta stock y va al diario.
create or replace function public.confirm_feed_issue(p_id uuid, p_stock jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  hdr public.feed_issues;
  lim numeric;
  r record;
  l public.feed_issue_lines;
  fid uuid;
  label text;
  n int;
begin
  select * into hdr from public.feed_issues where id = p_id for update;
  if not found or not public.is_member(hdr.company_id) then raise exception 'No se encontró el descargo'; end if;
  if hdr.status <> 'borrador' then
    raise exception 'El descargo % ya está %', public.feed_issue_label(hdr.doc_number), hdr.status;
  end if;
  label := public.feed_issue_label(hdr.doc_number);

  -- Obligatorios
  if hdr.warehouse_id is null then raise exception 'Elige la bodega de origen'; end if;
  if hdr.date > current_date + 1 then raise exception 'La fecha no puede ser futura'; end if;
  select count(*) into n from public.feed_issue_lines where issue_id = p_id;
  if n = 0 then raise exception 'Agrega al menos una línea'; end if;
  select line_no, item_name into r from public.feed_issue_lines
   where issue_id = p_id and (qty is null or unit_cost is null or (cycle_id is not null and kind = 'alimento' and coalesce(kg, 0) <= 0))
   order by line_no limit 1;
  if found then raise exception 'Línea % (%): falta cantidad, kg o costo', r.line_no, r.item_name; end if;
  -- Sin piscina solo los productos con «Prorratea» en Cuentas contables (0036).
  select l2.line_no, l2.item_name into r from public.feed_issue_lines l2
   where l2.issue_id = p_id and l2.cycle_id is null
     and not coalesce((select a.prorratea from public.product_account_for(hdr.company_id, l2.item_code, 'descargo') a), false)
   order by l2.line_no limit 1;
  if found then raise exception 'Línea % (%): falta la piscina (solo los productos que se prorratean van sin centro de costo)', r.line_no, r.item_name; end if;
  select l2.line_no, p.name into r from public.feed_issue_lines l2 join public.cycles c on c.id = l2.cycle_id join public.ponds p on p.id = c.pond_id
   where l2.issue_id = p_id and c.closed_at is not null limit 1;
  if found then raise exception 'Línea %: la corrida de % ya está cerrada', r.line_no, r.name; end if;

  -- Período cerrado (0007)
  if not public.cost_period_is_open(hdr.company_id, hdr.date) then
    raise exception 'El mes % está cerrado: usa una fecha de un mes abierto', to_char(hdr.date, 'MM/YYYY');
  end if;

  -- Tope por monto para el personal de campo
  select confirm_limit_usd into lim from public.inventory_settings where company_id = hdr.company_id;
  if lim is not null and hdr.total > lim and not public.is_admin(hdr.company_id) then
    raise exception 'El descargo suma USD % y supera el tope de USD % para campo: queda en borrador para que lo confirme la administración',
      to_char(hdr.total, 'FM999G999G990D00'), to_char(lim, 'FM999G999G990D00');
  end if;

  -- Stock: un descargo a la vez por bodega.
  perform pg_advisory_xact_lock(hashtext('feed_stock:' || hdr.warehouse_id::text));
  for r in
    select x.item_code, x.item_name, x.qty, x.unit,
           (p_stock->>x.item_code)::numeric as erp
      from (select item_code, min(item_name) item_name, min(unit) unit, sum(qty) qty
              from public.feed_issue_lines where issue_id = p_id group by item_code) x
  loop
    if r.erp is null then raise exception 'No se pudo leer el stock de % en el ERP', r.item_name; end if;
    if r.qty > r.erp + 0.0005 then
      raise exception 'Stock insuficiente de %: pides %, disponible % en el ERP', r.item_name, public.fmt_qty(r.qty), public.fmt_qty(greatest(r.erp, 0));
    end if;
  end loop;

  -- Registros de alimento y kardex.
  for l in select * from public.feed_issue_lines where issue_id = p_id order by line_no loop
    if l.cycle_id is null then
      -- Prorratea: sale de la bodega y va al diario sin centro de costo; no se carga a ninguna corrida.
      null;
    elsif l.kind = 'insumo' then
      -- Insumo (cal, probiótico, fertilizante…): no es alimento; su costo va a la etapa de la corrida.
      perform public.cost_sync_source(hdr.company_id, 'insumo', l.id, public.cost_stage(l.cycle_id, coalesce(l.phase_code, '30')),
        'INSUM', hdr.date, l.qty, coalesce(l.unit_name, l.unit), l.subtotal, label, l.item_name);
    else
    insert into public.feedings(company_id, cycle_id, phase_code, date, kg, bags, brand, cost, warehouse_doc, notes, issue_line_id)
    values (hdr.company_id, l.cycle_id, l.phase_code, hdr.date, l.kg, case when coalesce(l.unit_name, 'SACO') ilike 'SAC%' then l.qty end, l.item_name, l.subtotal,
            label, nullif(concat_ws(' · ', hdr.reference, hdr.notes), ''), l.id)
    returning id into fid;
    update public.feed_issue_lines set feeding_id = fid where id = l.id;
    end if;
    insert into public.stock_movements(company_id, warehouse_id, item_code, date, kind, qty, unit_cost, issue_id, line_id)
    values (hdr.company_id, hdr.warehouse_id, l.item_code, hdr.date, 'salida', -l.qty, l.unit_cost, p_id, l.id);
    if l.kind = 'alimento' and l.cycle_id is not null then
    insert into public.feed_items(company_id, erp_code, unit, kg_per_unit, unit_cost)
    values (hdr.company_id, l.item_code, l.unit, l.kg_per_unit, l.unit_cost)
    on conflict (company_id, erp_code) do update set unit_cost = excluded.unit_cost, updated_at = now();
    end if;
  end loop;

  update public.feed_issues set status = 'confirmado', confirmed_at = now(), confirmed_by = auth.uid() where id = p_id;
  perform public.feed_issue_log(p_id, 'confirmar', jsonb_build_object('status', 'borrador'),
    jsonb_build_object('status', 'confirmado', 'stock_erp', p_stock));
  return jsonb_build_object('id', p_id, 'doc_number', hdr.doc_number, 'lines', n);
end $$;

-- Diario del descargo: las líneas sin piscina (Prorratea) van al debe sin centro de costo.
create or replace function public.accounting_build_descargo(p_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare h public.feed_issues; lns jsonb;
begin
  select * into h from public.feed_issues where id = p_id;
  if not found then return null; end if;
  if h.status = 'anulado' then
    update public.accounting_entries set status = 'anulado', updated_at = now()
     where company_id = h.company_id and source = 'descargo' and source_id = p_id and exported_at is null;
    return null;
  end if;
  if h.status not in ('confirmado', 'contabilizado') then return null; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'product_code', l.item_code,
           'center', case when l.cycle_id is not null then public.stage_center_code(l.cycle_id, l.phase_code) end,
           'amount', l.subtotal,
           'description', case when l.cycle_id is null then 'Prorratea · ' || l.item_name else coalesce(f.name || ' ', '') || p.name end)), '[]')
    into lns
    from public.feed_issue_lines l
    left join public.cycles c on c.id = l.cycle_id
    left join public.ponds p on p.id = c.pond_id
    left join public.farms f on f.id = p.farm_id
   where l.issue_id = p_id;
  return public.accounting_write_entry(h.company_id, 'descargo', p_id, h.date, public.feed_issue_label(h.doc_number),
    'Descargo ' || public.feed_issue_label(h.doc_number) || coalesce(' · ' || nullif(trim(h.reference), ''), ''), 'descargo', lns);
end $$;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0036', 'prorratea_producto') on conflict (version) do nothing;
