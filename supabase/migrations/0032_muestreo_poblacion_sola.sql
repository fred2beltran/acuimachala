-- 0032 · Muestreo solo de población (atarraya), sin grameo.
-- El peso promedio deja de ser obligatorio: un muestreo trae peso, población o ambos.
-- Repetible: se puede ejecutar más de una vez.

alter table public.samplings alter column avg_weight_g drop not null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'samplings_peso_o_poblacion') then
    alter table public.samplings add constraint samplings_peso_o_poblacion
      check (avg_weight_g is not null or estimated_population is not null) not valid;
  end if;
end $$;

comment on column public.samplings.avg_weight_g is 'Grameo: peso promedio (g). Vacío si el muestreo fue solo de población con atarraya';

insert into public.schema_migrations (version, name) values ('0032', 'muestreo_poblacion_sola') on conflict (version) do nothing;
notify pgrst, 'reload schema';
