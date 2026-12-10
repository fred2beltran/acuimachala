-- 0045: peso objetivo de cosecha (Ajustes › Cosecha estimada).
-- El Inicio estima, con el crecimiento semanal de cada piscina, la fecha en que llega a este peso.
--
-- Se ejecuta una vez en el editor SQL de Supabase. No borra datos y se puede repetir.
-- Sin esta migración la app funciona igual y usa 20 g.

alter table public.companies add column if not exists harvest_target_g numeric(5,2) not null default 20;

do $$ begin
  alter table public.companies add constraint companies_harvest_target_g_check check (harvest_target_g between 1 and 60);
exception when duplicate_object then null;
end $$;

-- La tabla companies solo deja actualizar columnas con permiso explícito (0001, 0005).
grant update (harvest_target_g) on public.companies to authenticated;

insert into public.schema_migrations (version, name) values ('0045', 'peso_objetivo_cosecha') on conflict (version) do nothing;
