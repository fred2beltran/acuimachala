-- 0062: incluir el CIF absorbido por las cosechas en cycles_ledger_cost para que Producción y Cuadre muestren el mismo costo.
--
-- En 0061 cuadre_corridas sumó el CIF absorbido (harvest_cost_lines con stage = 'cif') al costo cargado de cada
-- corrida, pero cycles_ledger_cost (usado por Producción y la ficha de corrida) seguía sumando solo cost_movements.
-- Eso generaba avisos en «Qué no cuadra» («Producción muestra otro costo que el libro») exactamente por el monto
-- de CIF absorbido en cada piscina.
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0061. Se puede repetir.

create or replace function public.cycles_ledger_cost(p_cycles uuid[])
returns table (cycle_id uuid, total numeric)
language sql stable security definer set search_path = public as $$
  select y.id,
         coalesce((
           select sum(m.amount)
             from public.cost_centers c
             join public.cost_movements m on m.cost_center_id = c.id
            where c.company_id = y.company_id and (c.id = k.id or c.path like k.path || '.%')
         ), 0)
         + coalesce((
           select sum(l.amount)
             from public.harvests h
             join public.harvest_cost_lines l on l.harvest_id = h.id
            where h.cycle_id = y.id and h.voided_at is null and not h.legacy and l.stage = 'cif'
         ), 0)
    from public.cycles y
    join public.cost_centers k on k.cycle_id = y.id
   where y.id = any(p_cycles)
     and public.is_member(y.company_id)
$$;

revoke all on function public.cycles_ledger_cost(uuid[]) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke execute on function public.cycles_ledger_cost(uuid[]) from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then grant execute on function public.cycles_ledger_cost(uuid[]) to authenticated; end if;
end $$;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0062', 'cycles_ledger_cost_cif') on conflict (version) do nothing;
