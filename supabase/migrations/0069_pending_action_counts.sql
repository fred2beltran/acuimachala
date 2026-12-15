-- Fase 3 (Rendimiento SSR en AppLayout):
-- Reemplaza las 4 consultas en cascada de loadPendingCounts (cycles + feedings + water_readings + samplings)
-- por una única RPC segura por empresa, excluyendo registros anulados (voided_at IS NULL).

create or replace function public.pending_action_counts(cid uuid, d date)
returns table(total_cycles integer, alimento integer, agua integer, muestreos integer)
language sql
stable security definer
set search_path = public, pg_temp
as $$
  with open_cycles as (
    select c.id, c.stocking_date
      from public.cycles c
     where c.company_id = cid
       and c.closed_at is null
       and c.stocking_date is not null
       and public.is_member(cid)
  ),
  stocked as (
    select id from open_cycles where stocking_date <= d
  ),
  day_start as (
    select (d::timestamp at time zone 'America/Guayaquil') as ts
  )
  select
    (select count(*)::int from open_cycles) as total_cycles,
    (
      select count(*)::int
        from stocked s
       where not exists (
         select 1 from public.feedings f
          where f.cycle_id = s.id
            and f.date = d
            and f.voided_at is null
       )
    ) as alimento,
    (
      select count(*)::int
        from stocked s
       where not exists (
         select 1 from public.water_readings w, day_start ds
          where w.cycle_id = s.id
            and w.taken_at >= ds.ts
            and w.voided_at is null
       )
    ) as agua,
    (
      select count(*)::int
        from stocked s
       where not exists (
         select 1 from public.samplings m
          where m.cycle_id = s.id
            and m.date >= (d - 6)
            and m.avg_weight_g is not null
            and m.voided_at is null
       )
    ) as muestreos
  where public.is_member(cid)
$$;

revoke all on function public.pending_action_counts(uuid, date) from public, anon;
grant execute on function public.pending_action_counts(uuid, date) to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0069', 'pending_action_counts') on conflict (version) do nothing;
