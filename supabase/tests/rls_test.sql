\set ON_ERROR_STOP on
-- Dos usuarios de dos camaroneras distintas y un trabajador de campo.
insert into auth.users values
  ('00000000-0000-0000-0000-00000000000a', 'a@test'),
  ('00000000-0000-0000-0000-00000000000b', 'b@test'),
  ('00000000-0000-0000-0000-00000000000c', 'campo@test');

set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select public.create_company('Camaronera A') as company_a \gset
insert into ponds(company_id, name, hectares, status) values (:'company_a', 'P1', 8.5, 'activa') returning id as pond_a \gset
insert into cycles(company_id, pond_id, stocking_date, larvae_stocked, larvae_cost)
  values (:'company_a', :'pond_a', '2026-09-01', 1000000, 3500) returning id as cycle_a \gset
insert into feedings(company_id, cycle_id, date, kg, cost) values (:'company_a', :'cycle_a', '2026-09-02', 120, 150);
insert into memberships values (:'company_a', '00000000-0000-0000-0000-00000000000c', 'campo');

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
select public.create_company('Camaronera B') as company_b \gset

-- B no ve nada de A
do $$ begin
  if (select count(*) from companies) <> 1 then raise exception 'FALLO: B ve otras empresas'; end if;
  if (select count(*) from ponds) <> 0 then raise exception 'FALLO: B ve piscinas de A'; end if;
  if (select count(*) from feedings) <> 0 then raise exception 'FALLO: B ve alimentación de A'; end if;
end $$;

-- B no puede escribir en A
\set ON_ERROR_STOP off
insert into ponds(company_id, name, hectares) values (:'company_a', 'intruso', 1);
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if exists (select 1 from ponds where name = 'intruso') then raise exception 'FALLO: B escribió en A'; end if;
end $$;
set role authenticated;

-- B no puede mezclar su empresa con un ciclo de A
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
\set ON_ERROR_STOP off
insert into feedings(company_id, cycle_id, date, kg) values (:'company_b', :'cycle_a', '2026-09-03', 5);
\set ON_ERROR_STOP on

-- B no puede subirse el plan
\set ON_ERROR_STOP off
update companies set pond_limit = 999 where id = :'company_b';
\set ON_ERROR_STOP on

-- Campo: registra alimento, no crea piscinas
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000c', false);
insert into feedings(company_id, cycle_id, date, kg, cost) values (:'company_a', :'cycle_a', '2026-09-03', 130, 160);
\set ON_ERROR_STOP off
insert into ponds(company_id, name, hectares) values (:'company_a', 'P-campo', 1);
\set ON_ERROR_STOP on

-- Límite del plan gratis: 3 piscinas
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
insert into ponds(company_id, name, hectares) values (:'company_a', 'P2', 5), (:'company_a', 'P3', 5);
\set ON_ERROR_STOP off
insert into ponds(company_id, name, hectares) values (:'company_a', 'P4', 5);
\set ON_ERROR_STOP on

reset role;
do $$ begin
  if (select count(*) from feedings) <> 2 then raise exception 'FALLO: se esperaban 2 registros de alimento, hay %', (select count(*) from feedings); end if;
  if exists (select 1 from ponds where name in ('P-campo', 'P4')) then raise exception 'FALLO: piscina no permitida creada'; end if;
  if (select pond_limit from companies where name = 'Camaronera B') <> 3 then raise exception 'FALLO: B cambió su límite'; end if;
  raise notice 'OK: todas las pruebas de seguridad pasaron';
end $$;

-- Invitaciones ----------------------------------------------------------------
insert into auth.users values ('00000000-0000-0000-0000-00000000000d', 'nuevo@test');
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
insert into invitations(company_id, email, role) values (:'company_a', 'nuevo@test', 'campo');
-- campo no puede invitar
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000c', false);
\set ON_ERROR_STOP off
insert into invitations(company_id, email, role) values (:'company_a', 'otro@test', 'admin');
\set ON_ERROR_STOP on
-- B no ve las invitaciones de A
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
do $$ begin
  if (select count(*) from invitations) <> 0 then raise exception 'FALLO: B ve invitaciones de A'; end if;
end $$;
select count(*) as b_ve_miembros_a from company_members(:'company_a') \gset
-- El invitado entra y acepta
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000d', false);
select accept_invitations() as aceptadas \gset
-- Admin A no puede quitarse si es el único admin
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
\set ON_ERROR_STOP off
delete from memberships where user_id = '00000000-0000-0000-0000-00000000000a';
\set ON_ERROR_STOP on
select count(*) as miembros_a from company_members(:'company_a') \gset
reset role;
create temp table r as select :'aceptadas'::int as aceptadas, :'b_ve_miembros_a'::int as b_ve, :'miembros_a'::int as miembros;
do $$ declare x record; begin
  select * into x from r;
  if x.aceptadas <> 1 then raise exception 'FALLO: invitación no aceptada'; end if;
  if x.b_ve <> 0 then raise exception 'FALLO: B ve miembros de A'; end if;
  if x.miembros <> 3 then raise exception 'FALLO: se esperaban 3 miembros en A, hay %', x.miembros; end if;
  if exists (select 1 from invitations where email = 'otro@test') then raise exception 'FALLO: campo pudo invitar'; end if;
  if not exists (select 1 from memberships where user_id = '00000000-0000-0000-0000-00000000000d' and role = 'campo') then raise exception 'FALLO: invitado sin rol campo'; end if;
  raise notice 'OK: invitaciones';
end $$;
