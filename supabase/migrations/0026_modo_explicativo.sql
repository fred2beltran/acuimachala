-- 0026: modo explicativo (Ajustes). Muestra u oculta las ayudas de la app: el botón «+» de cada
-- indicador, los pasos del ciclo y las frases de «qué se anota». Encendido por defecto.
--
-- Se ejecuta una vez en el editor SQL de Supabase. No borra datos y se puede repetir.
-- Sin esta migración la app funciona igual, con las ayudas siempre visibles.

alter table public.companies add column if not exists explain_mode boolean not null default true;

-- La tabla companies solo deja actualizar columnas con permiso explícito (0001, 0005).
grant update (explain_mode) on public.companies to authenticated;
