-- 0010: detalle del muestreo (grameo y población con atarraya) y límites físicos
-- en los registros de producción.
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0009. No borra ni cambia datos.
-- Los límites se crean "not valid": solo se aplican a los registros nuevos, así que
-- un dato viejo fuera de rango no impide ejecutar la migración.

-- Grameo: la muestra pesada, para que la app calcule el peso promedio.
alter table public.samplings add column if not exists sample_count    int;
alter table public.samplings add column if not exists sample_weight_g numeric(10,1);
-- Población: lances de atarraya, área que cubre abierta y animales capturados.
alter table public.samplings add column if not exists cast_count      int;
alter table public.samplings add column if not exists cast_area_m2    numeric(5,2);
alter table public.samplings add column if not exists cast_animals    int;

comment on column public.samplings.sample_count    is 'Grameo: animales pesados';
comment on column public.samplings.sample_weight_g is 'Grameo: peso total de la muestra (g)';
comment on column public.samplings.cast_count      is 'Población: número de lances de atarraya';
comment on column public.samplings.cast_area_m2    is 'Población: área de la atarraya abierta (m²)';
comment on column public.samplings.cast_animals    is 'Población: animales capturados en todos los lances';

do $$
begin
  -- Muestreos
  if not exists (select 1 from pg_constraint where conname = 'samplings_rangos') then
    alter table public.samplings add constraint samplings_rangos check (
      avg_weight_g <= 60
      and (sample_count is null or sample_count between 1 and 5000)
      and (sample_weight_g is null or sample_weight_g > 0)
      and (cast_count is null or cast_count between 1 and 200)
      and (cast_area_m2 is null or cast_area_m2 between 0.5 and 40)
      and (cast_animals is null or cast_animals >= 0)
    ) not valid;
  end if;
  -- Calidad de agua
  if not exists (select 1 from pg_constraint where conname = 'water_rangos') then
    alter table public.water_readings add constraint water_rangos check (
      (oxygen_mg_l is null or oxygen_mg_l between 0 and 25)
      and (ph is null or ph between 3 and 12)
      and (temp_c is null or temp_c between 10 and 42)
      and (salinity_ppt is null or salinity_ppt between 0 and 70)
      and (water_exchange_pct is null or water_exchange_pct between 0 and 100)
    ) not valid;
  end if;
  -- Alimentación: más de 0 kg (un día sin alimento simplemente no se registra)
  if not exists (select 1 from pg_constraint where conname = 'feedings_rangos') then
    alter table public.feedings add constraint feedings_rangos check (kg > 0) not valid;
  end if;
  -- Cosechas: talla posible para camarón
  if not exists (select 1 from pg_constraint where conname = 'harvests_rangos') then
    alter table public.harvests add constraint harvests_rangos check (
      (avg_weight_g is null or avg_weight_g between 0.5 and 60)
      and price_per_lb <= 20
    ) not valid;
  end if;
end $$;
