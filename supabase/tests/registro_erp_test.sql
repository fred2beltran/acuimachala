\set ON_ERROR_STOP on
-- 0040: crear cuenta con cédula del ERP.

reset role;
alter table auth.users add column if not exists email_confirmed_at timestamptz;
update auth.users set email_confirmed_at = now();
select id as company_a from companies where name = 'Camaronera A' \gset
select set_config('t.ca', :'company_a', false) is not null as ok;
insert into db_connections(company_id, name, host, database_name, username, password_enc)
values (:'company_a', 'ERP registro', '10.0.0.5', 'erp', 'lector', 'v1:x:y:z') returning id as conn \gset
insert into inventory_settings(company_id, connection_id) values (:'company_a', :'conn')
on conflict (company_id) do update set connection_id = excluded.connection_id;
-- Llave de prueba y su huella.
select encode(sha256(convert_to('llave-del-servidor', 'UTF8')), 'hex') as h \gset

-- Solo un administrador activa; con la huella, el servidor lee la conexión sin sesión.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select registro_erp_estado(:'company_a') = 'ninguna' as ok;
select registro_erp_activar(:'company_a', :'h', true);
select registro_erp_estado(:'company_a') = 'esta' as ok;

set role anon;
select set_config('request.jwt.claim.sub', '', false);
do $$ begin
  if (select count(*) from registro_erp_conexion('otra-llave')) <> 0 then raise exception 'FALLO: conexión con llave equivocada'; end if;
  if (select host from registro_erp_conexion('llave-del-servidor')) <> '10.0.0.5' then raise exception 'FALLO: no lee la conexión'; end if;
  begin
    perform 1 from signup_erp;
    raise exception 'FALLO: anon lee signup_erp';
  exception when insufficient_privilege then null;
  end;
  begin
    perform registro_erp_guardar('otra-llave', 'x@test', '0705534477', 'u', 'N', 'A');
    raise exception 'FALLO: guardó sin llave';
  exception when insufficient_privilege then null;
  end;
  -- Cuenta ya confirmada: no se toma por este camino.
  begin
    perform registro_erp_guardar('llave-del-servidor', 'B@test', '0705534477', 'u', 'N', 'A');
    raise exception 'FALLO: aceptó un correo con cuenta';
  exception when raise_exception then
    if sqlerrm not like 'Ese correo ya tiene cuenta%' then raise; end if;
  end;
end $$;
select registro_erp_guardar('llave-del-servidor', 'Pedro@Test', '0705534477', 'pperez', ' Pedro ', 'Pérez');
-- Reintento con otro correo: reemplaza la invitación anterior de esa cédula.
select registro_erp_guardar('llave-del-servidor', 'pedro2@test', '0705534477', 'pperez', 'Pedro', 'Pérez');

reset role;
do $$ begin
  if exists (select 1 from invitations where email = 'pedro@test') then raise exception 'FALLO: quedó la invitación vieja'; end if;
  if not exists (select 1 from invitations where email = 'pedro2@test' and role = 'campo' and cedula = '0705534477' and nombres = 'Pedro')
    then raise exception 'FALLO: invitación con datos del ERP'; end if;
end $$;
-- Confirma el correo e ingresa: queda en Personas con acceso con perfil Campo.
insert into auth.users(id, email, email_confirmed_at) values ('00000000-0000-0000-0000-0000000000e1', 'pedro2@test', now());
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e1', false);
select accept_invitations() = 1 as ok;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
do $$ begin
  if not exists (select 1 from company_members(current_setting('t.ca')::uuid)
                  where email = 'pedro2@test' and role = 'campo' and cedula = '0705534477' and nombres = 'Pedro' and apellidos = 'Pérez' and usuario_erp = 'pperez')
    then raise exception 'FALLO: miembro sin datos del ERP'; end if;
end $$;

-- La misma cédula no crea otra cuenta.
set role anon;
select set_config('request.jwt.claim.sub', '', false);
do $$ begin
  perform registro_erp_guardar('llave-del-servidor', 'otro@test', '0705534477', 'x', 'X', 'Y');
  raise exception 'FALLO: cédula repetida';
exception when raise_exception then
  if sqlerrm not like 'Esa cédula ya tiene cuenta%' then raise; end if;
end $$;

-- Un miembro de campo no puede activar ni desactivar.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e1', false);
do $$ begin
  perform registro_erp_activar(current_setting('t.ca')::uuid, repeat('0', 64), false);
  raise exception 'FALLO: campo desactivó';
exception when insufficient_privilege then null;
end $$;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select registro_erp_activar(:'company_a', :'h', false);
select registro_erp_estado(:'company_a') = 'ninguna' as ok;
reset role;
