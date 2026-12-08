-- 0040: crear cuenta con la cédula validada en el ERP (Freddy, 2026-12-08).
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0039. Se puede repetir.
--
-- Flujo: en «Crear cuenta» la persona escribe cédula, correo y contraseña. El servidor de la app
-- busca la cédula en la tabla usuario del ERP (conexión ERP de la empresa que recibe registros);
-- si existe, guarda nombres, apellidos y usuario del ERP en una invitación con perfil Campo y crea la
-- cuenta. Al confirmar el correo e ingresar, la invitación se acepta y la persona queda en Equipo ›
-- Personas con acceso con esos datos.
--
-- Sin sesión, el servidor lee la conexión con una llave derivada de CONEXIONES_CLAVE; aquí solo se
-- guarda su huella (sha256), así que el navegador ni nadie sin esa variable puede pedirla.

-- 1. Datos de la persona en Equipo y en las invitaciones.
alter table public.memberships add column if not exists cedula text;
alter table public.memberships add column if not exists nombres text;
alter table public.memberships add column if not exists apellidos text;
alter table public.memberships add column if not exists usuario_erp text;
alter table public.invitations add column if not exists cedula text;
alter table public.invitations add column if not exists nombres text;
alter table public.invitations add column if not exists apellidos text;
alter table public.invitations add column if not exists usuario_erp text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'memberships_cedula_check') then
    alter table public.memberships add constraint memberships_cedula_check check (cedula is null or cedula ~ '^\d{10}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'invitations_cedula_check') then
    alter table public.invitations add constraint invitations_cedula_check check (cedula is null or cedula ~ '^\d{10}$');
  end if;
end $$;
-- Una cédula, una persona por empresa.
create unique index if not exists memberships_company_cedula on public.memberships(company_id, cedula) where cedula is not null;

-- 2. Empresa que recibe los registros (una sola en toda la plataforma).
create table if not exists public.signup_erp (
  id          boolean primary key default true check (id),
  company_id  uuid not null unique references public.companies(id) on delete cascade,
  token_hash  text not null check (token_hash ~ '^[0-9a-f]{64}$'),
  enabled_by  uuid references auth.users(id) on delete set null default auth.uid(),
  enabled_at  timestamptz not null default now()
);
alter table public.signup_erp enable row level security;
-- Sin políticas: solo se lee y escribe por las funciones de abajo.

-- 'esta' (esta empresa recibe los registros), 'otra' (otra empresa) o 'ninguna'.
create or replace function public.registro_erp_estado(cid uuid) returns text
language sql stable security definer set search_path = public as $$
  select case when not public.is_member(cid) then null
              when exists (select 1 from public.signup_erp where company_id = cid) then 'esta'
              when exists (select 1 from public.signup_erp) then 'otra'
              else 'ninguna' end;
$$;

-- Activa o desactiva los registros para esta empresa (solo admin, y con conexión ERP elegida).
create or replace function public.registro_erp_activar(cid uuid, p_hash text, p_activo boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin(cid) then raise exception 'Solo un administrador puede cambiar esto' using errcode = '42501'; end if;
  if not p_activo then
    delete from public.signup_erp where company_id = cid;
    return;
  end if;
  if exists (select 1 from public.signup_erp where company_id <> cid) then
    raise exception 'Otra empresa ya recibe las cuentas nuevas';
  end if;
  if not exists (select 1 from public.inventory_settings where company_id = cid and connection_id is not null) then
    raise exception 'Primero elige la conexión del ERP en Bodega › Ajustes';
  end if;
  insert into public.signup_erp(company_id, token_hash) values (cid, p_hash)
  on conflict (id) do update set company_id = excluded.company_id, token_hash = excluded.token_hash, enabled_by = auth.uid(), enabled_at = now();
end $$;

-- Conexión ERP de la empresa que recibe registros. Solo con la llave del servidor.
drop function if exists public.registro_erp_conexion(text);
create function public.registro_erp_conexion(p_token text)
returns table (company_id uuid, mode text, host text, port int, database_name text, username text, password_enc text, ssl_mode text,
               agent_url text, agent_key_enc text, cf_access_client_id text, cf_access_secret_enc text)
language sql stable security definer set search_path = public as $$
  select r.company_id, c.mode, c.host, c.port, c.database_name, c.username, c.password_enc, c.ssl_mode,
         c.agent_url, c.agent_key_enc, c.cf_access_client_id, c.cf_access_secret_enc
    from public.signup_erp r
    join public.inventory_settings s on s.company_id = r.company_id
    join public.db_connections c on c.id = s.connection_id
   where r.token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex');
$$;

-- Guarda los datos del ERP como invitación con perfil Campo (o completa una invitación que ya
-- existía, sin cambiar su perfil). Se acepta cuando la persona confirma el correo e ingresa.
create or replace function public.registro_erp_guardar(p_token text, p_email text, p_cedula text, p_usuario text, p_nombres text, p_apellidos text)
returns void
language plpgsql security definer set search_path = public as $$
declare cid uuid; em text := lower(trim(coalesce(p_email, '')));
begin
  select company_id into cid from public.signup_erp
   where token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex');
  if cid is null then raise exception 'El registro con cédula no está activo' using errcode = '42501'; end if;
  if em not like '%@%' then raise exception 'Revisa el correo: no parece válido'; end if;
  if coalesce(p_cedula, '') !~ '^\d{10}$' then raise exception 'La cédula tiene 10 dígitos'; end if;
  if exists (select 1 from public.memberships m where m.company_id = cid and m.cedula = p_cedula) then
    raise exception 'Esa cédula ya tiene cuenta. Ingresa con tu correo o recupera tu contraseña.';
  end if;
  -- Una cuenta ya confirmada no se toma por este camino (para unir a alguien existente: Equipo › Invitar).
  if exists (select 1 from auth.users u where lower(u.email) = em and u.email_confirmed_at is not null) then
    raise exception 'Ese correo ya tiene cuenta. Ingresa o recupera tu contraseña.';
  end if;
  -- Si la persona reintenta con otro correo, la invitación anterior de su cédula se reemplaza.
  delete from public.invitations where company_id = cid and cedula = p_cedula and email <> em and accepted_at is null;
  insert into public.invitations(company_id, email, role, cedula, nombres, apellidos, usuario_erp)
  values (cid, em, 'campo', p_cedula, nullif(trim(p_nombres), ''), nullif(trim(p_apellidos), ''), nullif(trim(p_usuario), ''))
  on conflict (company_id, email) do update
     set cedula = excluded.cedula, nombres = excluded.nombres, apellidos = excluded.apellidos,
         usuario_erp = excluded.usuario_erp, accepted_at = null;
end $$;

-- 3. Al aceptar la invitación, los datos pasan a Personas con acceso.
create or replace function public.accept_invitations() returns int
language plpgsql security definer set search_path = public as $$
declare my_email text; n int := 0;
begin
  if auth.uid() is null then return 0; end if;
  select lower(email) into my_email from auth.users where id = auth.uid();
  if my_email is null then return 0; end if;

  insert into public.memberships(company_id, user_id, role, cedula, nombres, apellidos, usuario_erp)
  select i.company_id, auth.uid(), i.role, i.cedula, i.nombres, i.apellidos, i.usuario_erp
  from public.invitations i
  where i.email = my_email and i.accepted_at is null
  on conflict (company_id, user_id) do update
     set cedula = coalesce(excluded.cedula, memberships.cedula), nombres = coalesce(excluded.nombres, memberships.nombres),
         apellidos = coalesce(excluded.apellidos, memberships.apellidos), usuario_erp = coalesce(excluded.usuario_erp, memberships.usuario_erp);
  get diagnostics n = row_count;

  update public.invitations set accepted_at = now()
  where email = my_email and accepted_at is null;
  return n;
end $$;

-- 4. Equipo muestra nombre, cédula y usuario del ERP.
drop function if exists public.company_members(uuid);
create function public.company_members(cid uuid)
returns table (user_id uuid, email text, role text, created_at timestamptz, cedula text, nombres text, apellidos text, usuario_erp text)
language sql stable security definer set search_path = public as $$
  select m.user_id, u.email::text, m.role, m.created_at, m.cedula, m.nombres, m.apellidos, m.usuario_erp
  from public.memberships m join auth.users u on u.id = m.user_id
  where m.company_id = cid and public.is_member(cid)
  order by m.created_at;
$$;

revoke all on table public.signup_erp from public, anon, authenticated;
revoke execute on function public.registro_erp_estado(uuid), public.registro_erp_activar(uuid, text, boolean),
  public.registro_erp_conexion(text), public.registro_erp_guardar(text, text, text, text, text, text),
  public.company_members(uuid) from public, anon;
grant execute on function public.registro_erp_estado(uuid), public.registro_erp_activar(uuid, text, boolean),
  public.company_members(uuid) to authenticated;
-- Sin sesión (Crear cuenta): solo funcionan con la llave del servidor.
grant execute on function public.registro_erp_conexion(text), public.registro_erp_guardar(text, text, text, text, text, text) to anon, authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0040', 'registro_cedula_erp') on conflict (version) do nothing;
