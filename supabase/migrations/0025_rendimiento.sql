-- 0025 Rendimiento: índices para las consultas más frecuentes y costo indirecto de varios ciclos
-- en una sola llamada. Se puede ejecutar más de una vez (todo es "if not exists" / "or replace").

-- 1. Índices --------------------------------------------------------------------------------
-- Ciclos abiertos y cerrados por empresa (Inicio, Registrar, menú de pendientes, siembra).
create index if not exists cycles_company_closed on public.cycles(company_id, closed_at desc);
-- Historial y reportes: registros por empresa y fecha (antes solo había índice por ciclo).
create index if not exists feedings_company_date on public.feedings(company_id, date desc);
create index if not exists samplings_company_date on public.samplings(company_id, date desc);
create index if not exists harvests_company_date on public.harvests(company_id, date desc);
create index if not exists water_company_taken on public.water_readings(company_id, taken_at desc);
-- Piscinas por camaronera (filtros y estructura de costos).
create index if not exists ponds_farm on public.ponds(farm_id) where farm_id is not null;
-- Costo indirecto prorrateado: solo los movimientos de prorrateo.
create index if not exists cost_movements_allocation on public.cost_movements(company_id, cost_center_id) where source_type = 'allocation';

-- 2. Costo indirecto de varios ciclos ------------------------------------------------------
-- Igual que cycle_indirect_cost (0013), pero para una lista de ciclos: el Inicio y el Excel de
-- ciclos hacen una llamada por lote en vez de una por ciclo. Solo devuelve ciclos de empresas
-- del usuario; los ciclos sin centro de costo no aparecen (la app los toma como 0).
create or replace function public.cycles_indirect_cost(p_cycles uuid[])
returns table (cycle_id uuid, total numeric)
language sql stable security definer set search_path = public as $$
  select y.id,
         coalesce((
           select sum(m.amount)
             from public.cost_movements m
             join public.cost_centers c on c.id = m.cost_center_id
            where m.company_id = y.company_id
              and m.source_type = 'allocation'
              and (c.id = cc.id or c.path like cc.path || '.%')
         ), 0)
    from public.cycles y
    join public.cost_centers cc on cc.cycle_id = y.id
   where y.id = any(p_cycles)
     and public.is_member(y.company_id)
$$;
grant execute on function public.cycles_indirect_cost(uuid[]) to authenticated;

-- 3. Estadísticas al día para que el planificador use los índices nuevos.
analyze public.cycles, public.feedings, public.samplings, public.harvests, public.expenses,
        public.water_readings, public.ponds, public.cost_movements;

-- Que la API (PostgREST) vea la función nueva sin esperar.
-- Registro (0027). En una base nueva 0027 aún no existe: allí se registra al correr 0027.
do $$ begin
  if to_regclass('public.schema_migrations') is not null then
    insert into public.schema_migrations (version, name) values ('0025', 'rendimiento') on conflict (version) do nothing;
  end if;
end $$;
notify pgrst, 'reload schema';
