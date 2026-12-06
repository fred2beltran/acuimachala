-- 0029: el descargo de bodega acepta cualquier producto del ERP y se puede hacer sin señal.
-- * Cada línea es "alimento" (crea el registro de alimento, como antes) o "insumo" (cal, probiótico,
--   fertilizante…: no crea alimento; su costo va a la etapa de la corrida como elemento INSUM).
-- * Un descargo hecho sin señal llega con su propio id (client_id): reenviarlo nunca lo duplica.
--   Al llegar se lee el stock del ERP y solo se graba si el saldo alcanza (confirm_feed_issue).
-- * Al anular, el costo de los insumos sale con el descargo.
-- Repetible.

alter table public.feed_issue_lines add column if not exists kind text not null default 'alimento';
do $$ begin
  alter table public.feed_issue_lines add constraint feed_issue_lines_kind_check check (kind in ('alimento', 'insumo'));
exception when duplicate_object then null; end $$;

-- Nueva fuente de costo: la línea de insumo del descargo.
alter table public.cost_movements drop constraint if exists cost_movements_source_type_check;
alter table public.cost_movements add constraint cost_movements_source_type_check
  check (source_type in ('feeding', 'stocking', 'expense', 'manual', 'allocation', 'traspaso', 'insumo'));
drop index if exists public.cost_movements_source;
create unique index cost_movements_source on public.cost_movements(source_type, source_id)
  where source_type in ('feeding', 'stocking', 'expense', 'insumo');

create or replace function public.save_feed_issue(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  cid uuid := (p->>'company_id')::uuid;
  iid uuid := nullif(p->>'id', '')::uuid;
  hdr public.feed_issues;
  before jsonb;
  after jsonb;
  bad text;
  ckey uuid := nullif(p->>'client_id', '')::uuid;
begin
  -- Un descargo hecho sin señal lleva su propio id: si ya llegó en un envío anterior, se usa ese.
  if iid is null and ckey is not null and exists (select 1 from public.feed_issues where id = ckey) then iid := ckey; end if;
  if cid is null or not public.is_member(cid) then
    raise exception 'No perteneces a esta empresa' using errcode = '42501';
  end if;
  if nullif(p->>'warehouse_id', '') is not null
     and not exists (select 1 from public.warehouses where id = (p->>'warehouse_id')::uuid and company_id = cid) then
    raise exception 'La bodega no es de esta empresa';
  end if;
  select l->>'cycle_id' into bad from jsonb_array_elements(coalesce(p->'lines', '[]')) l
   where nullif(l->>'cycle_id', '') is not null
     and not exists (select 1 from public.cycles c where c.id = (l->>'cycle_id')::uuid and c.company_id = cid)
   limit 1;
  if bad is not null then raise exception 'Una de las piscinas no es de esta empresa'; end if;

  if iid is null then
    insert into public.feed_issues(id, company_id, doc_number, date, warehouse_id, farm_id, area, consumption_type, reference, notes)
    values (coalesce(ckey, gen_random_uuid()), cid, public.next_doc_number(cid, 'feed_issues'), coalesce(nullif(p->>'date', '')::date, current_date),
            nullif(p->>'warehouse_id', '')::uuid, nullif(p->>'farm_id', '')::uuid, nullif(trim(p->>'area'), ''),
            coalesce(nullif(p->>'consumption_type', ''), 'alimentacion'), nullif(trim(p->>'reference'), ''), nullif(trim(p->>'notes'), ''))
    returning * into hdr;
  else
    select * into hdr from public.feed_issues where id = iid and company_id = cid for update;
    if not found then raise exception 'No se encontró el descargo'; end if;
    if hdr.status <> 'borrador' then
      raise exception 'El descargo % ya está %: no se puede cambiar', public.feed_issue_label(hdr.doc_number), hdr.status;
    end if;
    if hdr.created_by is distinct from auth.uid() and not public.is_admin(cid) then
      raise exception 'Solo quien lo creó o la administración puede cambiar este borrador' using errcode = '42501';
    end if;
    before := public.feed_issue_snapshot(iid);
    update public.feed_issues set
      date = coalesce(nullif(p->>'date', '')::date, date), warehouse_id = nullif(p->>'warehouse_id', '')::uuid,
      farm_id = nullif(p->>'farm_id', '')::uuid, area = nullif(trim(p->>'area'), ''),
      consumption_type = coalesce(nullif(p->>'consumption_type', ''), 'alimentacion'),
      reference = nullif(trim(p->>'reference'), ''), notes = nullif(trim(p->>'notes'), ''),
      updated_at = now(), updated_by = auth.uid()
    where id = iid;
    delete from public.feed_issue_lines where issue_id = iid;
  end if;

  insert into public.feed_issue_lines(issue_id, company_id, line_no, item_code, item_name, unit, unit_name, kg_per_unit, cycle_id, phase_code, qty, kg, unit_cost, kind)
  select hdr.id, cid, n::int, trim(l->>'item_code'), coalesce(nullif(trim(l->>'item_name'), ''), trim(l->>'item_code')),
         coalesce(nullif(l->>'unit', ''), 'saco'), nullif(trim(l->>'unit_name'), ''), coalesce(nullif(l->>'kg_per_unit', '')::numeric, 25),
         nullif(l->>'cycle_id', '')::uuid, coalesce(nullif(trim(l->>'phase_code'), ''), '30'), nullif(l->>'qty', '')::numeric, case when l->>'kind' = 'insumo' then null else nullif(l->>'kg', '')::numeric end, nullif(l->>'unit_cost', '')::numeric,
         case when l->>'kind' = 'insumo' then 'insumo' else 'alimento' end
    from jsonb_array_elements(coalesce(p->'lines', '[]')) with ordinality as x(l, n)
   where coalesce(trim(l->>'item_code'), '') <> '';

  update public.feed_issues set total = coalesce((select sum(subtotal) from public.feed_issue_lines where issue_id = hdr.id), 0)
   where id = hdr.id returning * into hdr;

  after := public.feed_issue_snapshot(hdr.id);
  if iid is null then
    perform public.feed_issue_log(hdr.id, 'crear', null, after);
  elsif (before - 'total') is distinct from (after - 'total') then
    -- El autoguardado no llena el historial: solo se anota si algo cambió.
    perform public.feed_issue_log(hdr.id, 'editar', before, after);
  end if;
  return jsonb_build_object('id', hdr.id, 'doc_number', hdr.doc_number, 'saved_at', now(), 'total', hdr.total);
end $$;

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
   where issue_id = p_id and (cycle_id is null or qty is null or unit_cost is null or (kind = 'alimento' and coalesce(kg, 0) <= 0))
   order by line_no limit 1;
  if found then raise exception 'Línea % (%): falta piscina, cantidad, kg o costo', r.line_no, r.item_name; end if;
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
    if l.kind = 'insumo' then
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
    if l.kind = 'alimento' then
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

-- Anulado el descargo, el costo de sus insumos sale (el alimento ya lo saca su propio registro).
create or replace function public.cost_on_feed_issue_void() returns trigger
language plpgsql security definer set search_path = public as $$
declare l record;
begin
  if new.status = 'anulado' and old.status is distinct from 'anulado' then
    for l in select id from public.feed_issue_lines where issue_id = new.id and kind = 'insumo' loop
      perform public.cost_sync_source(new.company_id, 'insumo', l.id, null, 'INSUM', new.date, null, null, 0);
    end loop;
  end if;
  return null;
end $$;
drop trigger if exists cost_feed_issue_void on public.feed_issues;
create trigger cost_feed_issue_void after update of status on public.feed_issues
  for each row execute function public.cost_on_feed_issue_void();

insert into public.schema_migrations (version, name) values ('0029', 'descargo_insumos_sin_senal') on conflict (version) do nothing;
