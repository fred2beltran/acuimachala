\set ON_ERROR_STOP on
-- 0057: pasar CIF al activo biológico a pedido y validar al cosechar (camaronera 52 de las pruebas anteriores).
reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
select id as f52 from farms where company_id = :'company_a' and code = '52' \gset
select c.id as c903 from cost_centers c join cost_centers f on f.farm_id = :'f52'
 where c.company_id = :'company_a' and c.path like f.path || '.903.%' and c.path ~ '\.903\.0001\.01$' \gset
\ir ../migrations/0057_cif_al_activo.sql
\ir ../migrations/0057_cif_al_activo.sql
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
insert into ponds(company_id, farm_id, name, hectares) values (:'company_a', :'f52', 'P03', 5) returning id as p3 \gset
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'p3', '2026-11-20') returning id as cy3 \gset
update cycles set stocking_date = '2026-12-01', larvae_stocked = 100000 where id = :'cy3';
-- 1. Con descargos sin prorratear, la cosecha no se registra.
\set ON_ERROR_STOP off
insert into harvests(company_id, cycle_id, date, pounds, avg_weight_g, harvest_type, presentation)
  values (:'company_a', :'cy3', '2026-12-14', 500, 12, 'final', 'entero');
\set ON_ERROR_STOP on
reset role;
select set_config('t.cy3', :'cy3', false) is not null as ok;
do $$ begin
  if exists (select 1 from harvests where cycle_id = current_setting('t.cy3')::uuid) then raise exception 'FALLO: cosechó con descargos sin prorratear'; end if;
  if harvest_cif_pendiente(current_setting('t.cy3')::uuid, '2026-12-14') not like 'Antes de cosechar prorratea%' then raise exception 'FALLO: mensaje de descargos'; end if;
end $$;
-- 2. Se prorratea todo al CIF 903 de la 52: ahora falta pasar el CIF.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select jsonb_agg(issue_line_id) as ls from prorrateo_pendientes where company_id = :'company_a' \gset
select prorratear(:'company_a', jsonb_build_object('date', '2026-12-14', 'destino', 'cif', 'center_ids', jsonb_build_array(:'c903'), 'line_ids', :'ls'::jsonb)) is not null as ok;
reset role;
do $$ begin
  if harvest_cif_pendiente(current_setting('t.cy3')::uuid, '2026-12-14') not like 'Antes de cosechar pasa los CIF%' then
    raise exception 'FALLO: mensaje de CIF (%)', harvest_cif_pendiente(current_setting('t.cy3')::uuid, '2026-12-14'); end if;
end $$;
-- 3. Pasar el CIF (partes iguales entre P01, P02 cerrada el 06/12 y P03): el 903 queda en cero y se puede cosechar.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select liquidar_cif(:'company_a', jsonb_build_object('date', '2026-12-14', 'farm_id', :'f52', 'basis', 'iguales')) as lid \gset
insert into harvests(company_id, cycle_id, date, pounds, avg_weight_g, harvest_type, presentation)
  values (:'company_a', :'cy3', '2026-12-14', 500, 12, 'final', 'entero') returning id as h3 \gset
reset role;
select set_config('t.lid', :'lid', false) is not null as a, set_config('t.h3', :'h3', false) is not null as b, set_config('t.c903', :'c903', false) is not null as c;
do $$ declare e record; begin
  if (select sum(amount) from cost_movements where cost_center_id = current_setting('t.c903')::uuid) <> 0 then raise exception 'FALLO: 903 no quedó en cero'; end if;
  select * into e from accounting_entries where source = 'liquidacion_cif' and source_id = current_setting('t.lid')::uuid;
  if e.doc not like 'CIF-%' or e.status <> 'listo' or e.total_debit <> e.total_credit then raise exception 'FALLO: diario CIF (% % %)', e.doc, e.status, e.missing; end if;
  -- La cosecha de P03 lleva su parte del CIF y su diario sale de 1.2.03.01.001.
  if (select cost from harvests where id = current_setting('t.h3')::uuid) <= 0 then raise exception 'FALLO: la cosecha no recogió el CIF'; end if;
  if exists (select 1 from accounting_entry_lines l join accounting_entries x on x.id = l.entry_id
              where x.source = 'cosecha' and x.source_id = current_setting('t.h3')::uuid and l.credit > 0 and l.account_code <> '1.2.03.01.001') then
    raise exception 'FALLO: la cosecha acredita fuera de 1.2.03.01.001'; end if;
end $$;
select 'cif_al_activo_test OK' as resultado;
