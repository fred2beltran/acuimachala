-- 0051: cuadre de la producción de camarón con los costos (pedido de Freddy, 2026-12-14). Solo lectura.
--
-- Por corrida devuelve, para Administración › Costos y contabilidad › Cuadre de producción:
-- - cargado: todo lo cargado en el libro de costos a la corrida y sus etapas (larva, alimento, insumos, prorrateos,
--   transferencias), y lo mismo por elemento de costo.
-- - a_cosechas, mortalidad, cierre: lo que sacaron de 1.2.03.01.001 las cosechas valoradas (0048), las mortalidades
--   anormales y el ajuste de cierre activos.
-- - saldo: lo que queda en la piscina (corrida_saldos). cargado = a_cosechas + mortalidad + cierre + saldo.
-- - diario_saldo: el mismo saldo según los diarios de la app (debe − haber en la cuenta de animales vivos con los
--   centros de la corrida, sin los diarios anulados). Si difiere del saldo del libro, falta o sobra un diario.
-- - diarios_incompletos: diarios con líneas en los centros de la corrida que están incompletos (sin cuenta).
-- - lineas_cosecha: suma de harvest_cost_lines por cosecha (debe igualar harvests.cost).
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0050. No cambia datos y se puede repetir.

-- Para sumar rápido los diarios por centro de costo.
create index if not exists accounting_entry_lines_center on public.accounting_entry_lines(company_id, cost_center_code);

create or replace function public.cuadre_corridas(p_cycles uuid[])
returns table(cycle_id uuid, cargado numeric, por_elemento jsonb, a_cosechas numeric, mortalidad numeric, cierre numeric,
              saldo numeric, diario_saldo numeric, diarios_incompletos int, lineas_cosecha jsonb)
language sql stable security definer set search_path = public as $$
  with y as (
    select y.id, y.company_id, k.id as center_id, k.path
      from public.cycles y join public.cost_centers k on k.cycle_id = y.id
     where y.id = any(p_cycles) and public.is_admin(y.company_id)
  ),
  centros as (
    select y.id as cycle_id, c.id as center_id, coalesce(c.erp_code, c.path) as code
      from y join public.cost_centers c on c.id = y.center_id or c.path like y.path || '.%'
  ),
  mov as (
    select ce.cycle_id, e.code as elemento, sum(m.amount) as amount
      from centros ce join public.cost_movements m on m.cost_center_id = ce.center_id
      left join public.cost_elements e on e.id = m.cost_element_id
     group by ce.cycle_id, e.code
  ),
  cos as (
    select h.cycle_id, h.id as harvest_id, sum(l.amount) as amount
      from public.harvests h join public.harvest_cost_lines l on l.harvest_id = h.id
     where h.cycle_id = any(p_cycles) and h.voided_at is null and not h.legacy
     group by h.cycle_id, h.id
  ),
  aj as (
    select a.cycle_id, a.kind, sum(l.amount) as amount
      from public.corrida_ajustes a join public.corrida_ajuste_lineas l on l.ajuste_id = a.id
     where a.cycle_id = any(p_cycles) and a.status = 'activo'
     group by a.cycle_id, a.kind
  ),
  acc as (
    select y.id as cycle_id, coalesce(nullif(trim(s.animals_account), ''), '1.2.03.01.001') as cuenta
      from y left join public.inventory_settings s on s.company_id = y.company_id
  ),
  dia as (
    select acc.cycle_id,
           sum(l.debit - l.credit) filter (where l.account_code = acc.cuenta) as saldo,
           count(distinct e.id) filter (where e.status = 'incompleto')::int as incompletos
      from acc
      join y on y.id = acc.cycle_id
      join public.accounting_entry_lines l on l.company_id = y.company_id
       and l.cost_center_code in (select ce.code from centros ce where ce.cycle_id = acc.cycle_id)
      join public.accounting_entries e on e.id = l.entry_id and e.status <> 'anulado'
     group by acc.cycle_id
  )
  select y.id,
         coalesce((select sum(amount) from mov where mov.cycle_id = y.id), 0),
         coalesce((select jsonb_object_agg(coalesce(elemento, 'SIN'), round(amount, 2)) from mov where mov.cycle_id = y.id), '{}'::jsonb),
         coalesce((select sum(amount) from cos where cos.cycle_id = y.id), 0),
         coalesce((select sum(amount) from aj where aj.cycle_id = y.id and aj.kind = 'mortalidad'), 0),
         coalesce((select sum(amount) from aj where aj.cycle_id = y.id and aj.kind = 'cierre'), 0),
         coalesce((select sum(s.saldo) from public.corrida_saldos(y.id, null, null, null) s), 0),
         coalesce((select dia.saldo from dia where dia.cycle_id = y.id), 0),
         coalesce((select dia.incompletos from dia where dia.cycle_id = y.id), 0),
         coalesce((select jsonb_object_agg(cos.harvest_id, round(cos.amount, 2)) from cos where cos.cycle_id = y.id), '{}'::jsonb)
    from y
$$;

revoke all on function public.cuadre_corridas(uuid[]) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke execute on function public.cuadre_corridas(uuid[]) from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then grant execute on function public.cuadre_corridas(uuid[]) to authenticated; end if;
end $$;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0051', 'cuadre_produccion') on conflict (version) do nothing;
