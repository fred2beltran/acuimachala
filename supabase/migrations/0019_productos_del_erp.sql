-- 0019: los productos son del ERP y la app solo los lee y los asigna.
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0018. No borra datos y se puede repetir.
--
-- - La consulta del ERP ahora trae la unidad (saeunid) y el código de barras (prod_cod_barra).
--   Cada línea del descargo guarda la unidad tal como la nombra el ERP.
-- - feed_items deja de editarse desde la app: solo guarda el último costo usado, y lo escribe
--   la confirmación del descargo. La administración ya no puede cambiar unidad, kg, mínimo ni código de barras.

alter table public.feed_issue_lines add column if not exists unit_name text;

drop policy if exists feed_items_admin on public.feed_items;
revoke insert, update, delete on public.feed_items from authenticated;

create or replace function public.save_feed_issue(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  cid uuid := (p->>'company_id')::uuid;
  iid uuid := nullif(p->>'id', '')::uuid;
  hdr public.feed_issues;
  before jsonb;
  after jsonb;
  bad text;
begin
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
    insert into public.feed_issues(company_id, doc_number, date, warehouse_id, farm_id, area, consumption_type, reference, notes)
    values (cid, public.next_doc_number(cid, 'feed_issues'), coalesce(nullif(p->>'date', '')::date, current_date),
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

  insert into public.feed_issue_lines(issue_id, company_id, line_no, item_code, item_name, unit, unit_name, kg_per_unit, cycle_id, qty, kg, unit_cost)
  select hdr.id, cid, n::int, trim(l->>'item_code'), coalesce(nullif(trim(l->>'item_name'), ''), trim(l->>'item_code')),
         coalesce(nullif(l->>'unit', ''), 'saco'), nullif(trim(l->>'unit_name'), ''), coalesce(nullif(l->>'kg_per_unit', '')::numeric, 25),
         nullif(l->>'cycle_id', '')::uuid, nullif(l->>'qty', '')::numeric, nullif(l->>'kg', '')::numeric, nullif(l->>'unit_cost', '')::numeric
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

notify pgrst, 'reload schema';
