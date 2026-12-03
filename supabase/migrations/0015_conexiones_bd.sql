-- 0015: conexiones a bases de datos PostgreSQL externas (por ejemplo, la del ERP).
--
-- Solo los administradores de la empresa las ven, crean, editan o borran.
-- La contraseña nunca se guarda en claro: el servidor de la app la cifra (AES-256-GCM)
-- con la variable de entorno CONEXIONES_CLAVE antes de guardarla, y solo el servidor
-- la descifra para probar la conexión. El navegador nunca la recibe.
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0014. No borra datos.

create table if not exists public.db_connections (
  id                 uuid primary key default gen_random_uuid(),
  company_id         uuid not null references public.companies(id) on delete cascade,
  name               text not null check (length(trim(name)) between 1 and 80),
  host               text not null check (length(trim(host)) between 1 and 255),
  port               integer not null default 5432 check (port between 1 and 65535),
  database_name      text not null check (length(trim(database_name)) between 1 and 128),
  username           text not null check (length(trim(username)) between 1 and 128),
  password_enc       text not null,
  ssl_mode           text not null default 'disable' check (ssl_mode in ('disable', 'require', 'no-verify')),
  last_test_at       timestamptz,
  last_test_ok       boolean,
  last_test_message  text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (company_id, name)
);

create index if not exists db_connections_company_idx on public.db_connections(company_id);

alter table public.db_connections enable row level security;
drop policy if exists db_connections_admin on public.db_connections;
create policy db_connections_admin on public.db_connections for all
  using (public.is_admin(company_id)) with check (public.is_admin(company_id));

grant select, insert, update, delete on public.db_connections to authenticated;
