-- 0031: sección Laboratorio del registro de agua (Ajustes › Registro de agua).
-- Muestra u oculta amonio total, nitrito y alcalinidad en el formulario. Oculta por defecto.
--
-- Se ejecuta una vez en el editor SQL de Supabase. No borra datos y se puede repetir.
-- Sin esta migración la app funciona igual, con la sección oculta.

alter table public.companies add column if not exists water_lab boolean not null default false;

-- La tabla companies solo deja actualizar columnas con permiso explícito (0001, 0005).
grant update (water_lab) on public.companies to authenticated;

insert into public.schema_migrations (version, name) values ('0031', 'laboratorio_agua') on conflict (version) do nothing;
