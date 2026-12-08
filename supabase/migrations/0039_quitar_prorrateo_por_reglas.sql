-- 0039: se quita el prorrateo mensual por reglas (Freddy, 2026-12-08).
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0038. Se puede repetir.
--
-- El único prorrateo es el de los descargos sin centro de costo (Costos › Prorrateo, 0037/0038), que no
-- cambia. Se borran, sin dejar histórico:
--   - las reglas (allocation_rules), las corridas del prorrateo (allocation_runs) y sus movimientos de
--     costo (cost_movements con origen 'allocation'): el costo vuelve a quedar donde se registró;
--   - las funciones run_allocation y reverse_allocation, y el arreglo de pre-criaderos que se disparaba
--     al correrlo;
--   - el origen 'allocation' del libro de costos.
-- Los centros indirectos 1.NN.901–905 siguen (ya no crean reglas). El costo indirecto de una corrida
-- (indicadores, ficha) pasa a ser lo que recibió del prorrateo de descargos.

-- 1. Movimientos del prorrateo por reglas (también en meses cerrados: no se deja histórico).
do $$ begin
  if to_regclass('public.allocation_runs') is not null then
    alter table public.cost_movements disable trigger user;
    delete from public.cost_movements where source_type = 'allocation';
    alter table public.cost_movements enable trigger user;
  end if;
end $$;
alter table public.cost_movements drop column if exists allocation_run_id;
drop index if exists public.cost_movements_allocation;
alter table public.cost_movements drop constraint if exists cost_movements_source_type_check;
alter table public.cost_movements add constraint cost_movements_source_type_check
  check (source_type in ('feeding', 'stocking', 'expense', 'manual', 'traspaso', 'insumo', 'transferencia', 'prorrateo'));

-- 2. Funciones y tablas.
drop trigger if exists bio_transfer_settle_on_allocation on public.allocation_runs;
drop function if exists public.bio_transfer_settle_company();
drop function if exists public.run_allocation(uuid, date);
drop function if exists public.reverse_allocation(uuid);
drop table if exists public.allocation_runs cascade;
drop table if exists public.allocation_rules cascade;

-- Los pre-criaderos transferidos vuelven a quedar en 0 sin los movimientos quitados.
do $$ declare t record; begin
  for t in select id from public.bio_transfers where status = 'confirmada' order by date, doc_number loop
    perform public.bio_transfer_settle(t.id);
  end loop;
end $$;

-- La revisión de empresa queda solo para los mapeos de cuentas.
create or replace function public.cost_check_refs() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_table_name = 'account_mappings' then
    if not exists (select 1 from public.cost_elements where id = new.cost_element_id and company_id = new.company_id) then
      raise exception 'El elemento de costo es de otra empresa';
    end if;
  end if;
  return new;
end $$;

-- 3. Los centros indirectos de una camaronera ya no crean reglas.
create or replace function public.cost_farm_service(fid uuid, scode text) returns uuid
language plpgsql security definer set search_path = public as $$
declare f record;
begin
  select * into f from public.farms where id = fid;
  if f.id is null then raise exception 'Camaronera no encontrada'; end if;
  return public.cost_ensure_farm_service(fid, scode);
end $$;

-- 4. Costo indirecto de una corrida = lo que le tocó del prorrateo de descargos.
create or replace function public.cycle_indirect_cost(p_cycle uuid) returns numeric
language plpgsql stable security definer set search_path = public as $$
declare cid uuid; corrida record; total numeric;
begin
  select company_id into cid from public.cycles where id = p_cycle;
  if cid is null or not public.is_member(cid) then return 0; end if;
  select id, path into corrida from public.cost_centers where cycle_id = p_cycle;
  if corrida.id is null then return 0; end if;
  select coalesce(sum(m.amount), 0) into total
    from public.cost_movements m join public.cost_centers c on c.id = m.cost_center_id
   where m.company_id = cid and m.source_type = 'prorrateo' and (c.id = corrida.id or c.path like corrida.path || '.%');
  return total;
end $$;
grant execute on function public.cycle_indirect_cost(uuid) to authenticated;

create or replace function public.cycles_indirect_cost(p_cycles uuid[])
returns table (cycle_id uuid, total numeric)
language sql stable security definer set search_path = public as $$
  select y.id,
         coalesce((
           select sum(m.amount)
             from public.cost_movements m
             join public.cost_centers c on c.id = m.cost_center_id
            where m.company_id = y.company_id
              and m.source_type = 'prorrateo'
              and (c.id = cc.id or c.path like cc.path || '.%')
         ), 0)
    from public.cycles y
    join public.cost_centers cc on cc.cycle_id = y.id
   where y.id = any(p_cycles)
     and public.is_member(y.company_id)
$$;
grant execute on function public.cycles_indirect_cost(uuid[]) to authenticated;
create index if not exists cost_movements_prorrateo on public.cost_movements(company_id, cost_center_id) where source_type = 'prorrateo';

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0039', 'quitar_prorrateo_por_reglas') on conflict (version) do nothing;
