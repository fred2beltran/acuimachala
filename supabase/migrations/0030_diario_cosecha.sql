-- 0030: diario contable de la cosecha.
--
-- Asiento (provisional, hasta recibir las directrices técnicas de cosecha):
--   Debe  inventario de camarón cosechado   cuenta débito del producto camarón del ERP (movimiento cosecha)
--   Haber 1.2.03.01.001 ANIMALES VIVOS       cuenta crédito del mismo producto (movimiento cosecha)
-- por el costo acumulado de la corrida (todo lo cargado a sus etapas: larva, alimento, insumos, prorrateos…).
--
-- Reglas:
-- - El producto camarón se elige en Ajustes › Descargo de bodega (inventory_settings.harvest_item_code)
--   y sus cuentas en Administración › Cuentas contables (movimiento cosecha o general).
-- - El costo se reparte entre las cosechas de la corrida (raleos y final) según las libras.
--   Mientras no haya cosecha final ni corrida cerrada, los raleos quedan "incompletos" (sin valor):
--   se valoran cuando llega la cosecha final.
-- - Cosecha anulada: su diario queda anulado y el costo se reparte entre las demás.
-- - "Actualizar diarios" también los vuelve a armar (por ejemplo, si llegó un costo después de cosechar).
-- - Un diario ya exportado no se vuelve a armar.
-- Repetible.

alter table public.accounting_entries drop constraint if exists accounting_entries_source_check;
alter table public.accounting_entries add constraint accounting_entries_source_check
  check (source in ('descargo', 'siembra', 'cosecha'));

alter table public.inventory_settings add column if not exists harvest_item_code text;

-- Costo acumulado de una corrida: lo cargado a la corrida y a sus etapas.
create or replace function public.cycle_accumulated_cost(cyid uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(m.amount), 0)
    from public.cost_centers k
    join public.cost_centers c on c.company_id = k.company_id and (c.id = k.id or c.path like k.path || '.%')
    join public.cost_movements m on m.cost_center_id = c.id
   where k.cycle_id = cyid
$$;

-- Arma (o vuelve a armar) los diarios de todas las cosechas de una corrida.
create or replace function public.accounting_build_cosecha(cyid uuid) returns int
language plpgsql security definer set search_path = public as $$
declare
  cy record; h record; prod text; total numeric; lbs numeric; given numeric := 0; amt numeric;
  ready boolean; n int := 0; left_n int; eid uuid; label text;
begin
  select y.id, y.company_id, y.closed_at, p.name as pond_name, f.name as farm_name into cy
    from public.cycles y join public.ponds p on p.id = y.pond_id left join public.farms f on f.id = p.farm_id
   where y.id = cyid;
  if not found then return 0; end if;
  label := coalesce(cy.farm_name || ' ', '') || cy.pond_name;
  select nullif(trim(harvest_item_code), '') into prod from public.inventory_settings where company_id = cy.company_id;

  -- Anuladas: su diario queda anulado (si no se exportó).
  update public.accounting_entries e set status = 'anulado', updated_at = now()
    from public.harvests h2
   where e.company_id = cy.company_id and e.source = 'cosecha' and e.source_id = h2.id and e.exported_at is null
     and h2.cycle_id = cyid and h2.voided_at is not null;

  select coalesce(sum(pounds), 0), count(*) into lbs, left_n from public.harvests where cycle_id = cyid and voided_at is null;
  if left_n = 0 then return 0; end if;
  ready := cy.closed_at is not null
        or exists (select 1 from public.harvests where cycle_id = cyid and voided_at is null and harvest_type = 'final');
  total := case when ready then round(public.cycle_accumulated_cost(cyid), 2) else 0 end;

  for h in select * from public.harvests where cycle_id = cyid and voided_at is null order by date, created_at loop
    left_n := left_n - 1;
    -- La última se lleva el resto (centavos de redondeo).
    amt := case when left_n = 0 then total - given else round(total * h.pounds / nullif(lbs, 0), 2) end;
    given := given + amt;
    eid := public.accounting_write_entry(cy.company_id, 'cosecha', h.id, h.date,
      'Cosecha ' || cy.pond_name || coalesce(' ' || case when h.doc_number is not null then 'COS-' || lpad(h.doc_number::text, 6, '0') end, ''),
      'Cosecha ' || label || ' · ' || to_char(h.pounds, 'FM999G999G990D00') || ' lb' || coalesce(' · ' || h.harvest_type, ''),
      'cosecha',
      jsonb_build_array(jsonb_build_object('product_code', coalesce(prod, 'SIN-PRODUCTO-CAMARON'), 'center', null,
                                           'amount', amt, 'description', 'Cosecha ' || label)));
    -- Motivo claro cuando aún no se puede valorar o falta el producto.
    update public.accounting_entries set
      missing = case
        when prod is null then 'Elige el producto camarón del ERP en Ajustes › Descargo de bodega'
        when not ready then 'Se valora con la cosecha final de la corrida'
        when total = 0 then 'La corrida no tiene costos cargados'
        else missing end,
      status = case when prod is null or not ready or total = 0 then 'incompleto' else status end
    where id = eid and exported_at is null;
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.accounting_on_harvest() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then perform public.accounting_build_cosecha(old.cycle_id); end if;
  if tg_op in ('INSERT', 'UPDATE') and (tg_op = 'INSERT' or new.cycle_id is distinct from old.cycle_id) then
    perform public.accounting_build_cosecha(new.cycle_id);
  end if;
  if tg_op = 'DELETE' then
    delete from public.accounting_entries where company_id = old.company_id and source = 'cosecha' and source_id = old.id and exported_at is null;
  end if;
  return null;
end $$;
drop trigger if exists zz_accounting_harvest on public.harvests;
create trigger zz_accounting_harvest after insert or update or delete on public.harvests
  for each row execute function public.accounting_on_harvest();

-- Al cerrar o reabrir la corrida se vuelven a valorar sus cosechas.
create or replace function public.accounting_on_cycle_close() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.closed_at is distinct from old.closed_at then perform public.accounting_build_cosecha(new.id); end if;
  return null;
end $$;
drop trigger if exists zz_accounting_cycle_close on public.cycles;
create trigger zz_accounting_cycle_close after update of closed_at on public.cycles
  for each row execute function public.accounting_on_cycle_close();

-- "Actualizar diarios": también las cosechas del período.
create or replace function public.accounting_rebuild(cid uuid, d1 date, d2 date) returns int
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  if not public.is_admin(cid) then raise exception 'Solo la administración puede generar diarios' using errcode = '42501'; end if;
  for r in select id from public.feed_issues where company_id = cid and date between d1 and d2 and status <> 'borrador' order by date, doc_number loop
    perform public.accounting_build_descargo(r.id); n := n + 1;
  end loop;
  for r in select id from public.cycles where company_id = cid and stocking_date between d1 and d2 and larvae_item_code is not null loop
    perform public.accounting_build_siembra(r.id); n := n + 1;
  end loop;
  for r in select distinct cycle_id from public.harvests where company_id = cid and date between d1 and d2 loop
    n := n + public.accounting_build_cosecha(r.cycle_id);
  end loop;
  return n;
end $$;

-- Cosechas ya registradas: arma sus diarios.
do $$ declare r record; begin
  for r in select distinct cycle_id from public.harvests loop perform public.accounting_build_cosecha(r.cycle_id); end loop;
end $$;

revoke all on function public.accounting_build_cosecha(uuid) from public, anon, authenticated;
revoke all on function public.cycle_accumulated_cost(uuid) from public, anon, authenticated;
grant execute on function public.accounting_rebuild(uuid, date, date) to authenticated;

insert into public.schema_migrations (version, name) values ('0030', 'diario_cosecha') on conflict (version) do nothing;
notify pgrst, 'reload schema';
