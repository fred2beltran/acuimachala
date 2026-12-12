\set ON_ERROR_STOP on
-- 0048: costeo de la cosecha por etapa, mortalidad anormal y ajuste de cierre.

reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
select id as wh from warehouses where company_id = :'company_a' limit 1 \gset
select count(*) as legacy_n from harvests where legacy \gset
select count(*) as legacy_e from accounting_entries e join harvests h on h.id = e.source_id where e.source = 'cosecha' and h.legacy \gset
do $$ begin
  if (select count(*) from harvests where not legacy) <> 0 then raise exception 'FALLO: las cosechas anteriores deben quedar como histórico'; end if;
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);

insert into farms(company_id, code, name) values (:'company_a', '63', 'Camaronera 63') returning id as f63 \gset
insert into ponds(company_id, farm_id, name, hectares) values (:'company_a', :'f63', 'P01', 10) returning id as p1 \gset
insert into ponds(company_id, farm_id, name, hectares) values (:'company_a', :'f63', 'P02', 10) returning id as p2 \gset
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'p1', '2026-10-01') returning id as cy \gset
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'p2', '2026-10-01') returning id as cy2 \gset

-- .10 Preparación: 4.200 de insumos antes de sembrar.
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', '2026-10-03',
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'CAL', 'item_name', 'Cal', 'unit', 'kg', 'unit_name', 'KG', 'kind', 'insumo',
                                                'cycle_id', :'cy', 'qty', 420, 'unit_cost', 10)))))->>'id' as d0 \gset
select confirm_feed_issue(:'d0', '{"CAL": 100000}') is not null as ok;
-- .20 Siembra: larva 4.200.
update cycles set stocking_date = '2026-10-05', larvae_stocked = 1500000, larvae_cost = 4200 where id in (:'cy', :'cy2');
-- .30 Engorde: 26.000 de balanceado.
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', '2026-11-20',
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'BAL35', 'item_name', 'Balanceado 35%', 'unit', 'saco', 'kind', 'alimento',
                                                'cycle_id', :'cy', 'qty', 1000, 'kg', 25000, 'unit_cost', 26)))))->>'id' as d1 \gset
select confirm_feed_issue(:'d1', '{"BAL35": 100000}') is not null as ok;
-- .40 Cosecha: 600 de hielo para el raleo (insumo a 40).
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', '2026-12-01',
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'HIELO', 'item_name', 'Hielo', 'unit', 'kg', 'unit_name', 'SACO', 'kind', 'insumo',
                                                'cycle_id', :'cy', 'phase_code', '40', 'qty', 60, 'unit_cost', 10)))))->>'id' as d2 \gset
select confirm_feed_issue(:'d2', '{"HIELO": 100000}') is not null as ok;
-- Muestreo de población el 1 de diciembre: 1.150.000 animales de 15 g.
insert into samplings(company_id, cycle_id, date, avg_weight_g, estimated_population) values (:'company_a', :'cy', '2026-12-01', 15, 1150000);

reset role;
select set_config('t.cy', :'cy', false) is not null as ok;
do $$ declare cy uuid := current_setting('t.cy')::uuid; begin
  if (select string_agg(stage || '=' || saldo, ',' order by stage) from corrida_saldos(cy, null, null, null)) <> '10=4200.00,20=4200.00,30=26000.00,40=600.00' then
    raise exception 'FALLO: saldos iniciales (%)', (select string_agg(stage || '=' || saldo, ',' order by stage) from corrida_saldos(cy, null, null, null)); end if;
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);

-- Errores: raleo sin tipo, raleo sin población (otra corrida), raleo más grande que la biomasa.
\set ON_ERROR_STOP off
insert into harvests(company_id, cycle_id, date, pounds, avg_weight_g) values (:'company_a', :'cy', '2026-12-02', 9000, 15);
insert into harvests(company_id, cycle_id, date, pounds, avg_weight_g, harvest_type) values (:'company_a', :'cy2', '2026-12-02', 9000, 15, 'raleo');
insert into harvests(company_id, cycle_id, date, pounds, avg_weight_g, harvest_type) values (:'company_a', :'cy', '2026-12-02', 40000, 15, 'raleo');
\set ON_ERROR_STOP on

-- Raleo del 2 de diciembre: 9.000 lb a 15 g, cola.
insert into harvests(company_id, cycle_id, date, pounds, avg_weight_g, harvest_type, presentation)
  values (:'company_a', :'cy', '2026-12-02', 9000, 15, 'raleo', 'cola') returning id as h1 \gset
reset role;
select set_config('t.h1', :'h1', false) is not null as ok;
do $$ declare h uuid := current_setting('t.h1')::uuid; pct numeric := 9000 / round(1150000 * 15 / 453.59237, 2); e record; begin
  if (select count(*) from harvests where cycle_id = current_setting('t.cy')::uuid) <> 1 then raise exception 'FALLO: los errores no deben grabar'; end if;
  if (select cost from harvests where id = h) <> round(4200 * pct, 2) * 2 + round(26000 * pct, 2) + 600 then
    raise exception 'FALLO: costo del raleo % (esperado %)', (select cost from harvests where id = h), round(4200 * pct, 2) * 2 + round(26000 * pct, 2) + 600; end if;
  if (select biomass_lb from harvests where id = h) <> 38029.74 then raise exception 'FALLO: biomasa (%)', (select biomass_lb from harvests where id = h); end if;
  select * into e from accounting_entries where source = 'cosecha' and source_id = h;
  if e.status <> 'listo' or e.total_debit <> e.total_credit or e.total_debit <> (select cost from harvests where id = h) then
    raise exception 'FALLO: diario del raleo (% % %)', e.status, e.total_debit, e.total_credit; end if;
  if e.doc not like 'COS-%' or e.description not like '%raleo · 23_67 % de la biomasa%' then raise exception 'FALLO: concepto (% / %)', e.doc, e.description; end if;
  if (select string_agg(account_code || ' ' || coalesce(right(cost_center_code, 3), '-') || ' ' || debit || '/' || credit, ', ' order by line_no)
        from accounting_entry_lines where entry_id = e.id)
     <> format('1.1.07.01.002 .40 %s/0.00, 1.2.03.01.001 .10 0.00/%s, 1.2.03.01.001 .20 0.00/%s, 1.2.03.01.001 .30 0.00/%s, 1.2.03.01.001 .40 0.00/600.00',
               (select cost from harvests where id = h), round(4200 * pct, 2), round(4200 * pct, 2), round(26000 * pct, 2)) then
    raise exception 'FALLO: líneas del raleo (%)', (select string_agg(account_code || ' ' || coalesce(right(cost_center_code, 3), '-') || ' ' || debit || '/' || credit, ', ' order by line_no)
        from accounting_entry_lines where entry_id = e.id); end if;
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);

-- Más engorde (12.000) y hielo de la final (2.400).
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', '2026-12-05',
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'BAL35', 'item_name', 'Balanceado 35%', 'unit', 'saco', 'kind', 'alimento',
                                                'cycle_id', :'cy', 'qty', 400, 'kg', 10000, 'unit_cost', 30)))))->>'id' as d3 \gset
select confirm_feed_issue(:'d3', '{"BAL35": 100000}') is not null as ok;
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', '2026-12-08',
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'HIELO', 'item_name', 'Hielo', 'unit', 'kg', 'unit_name', 'SACO', 'kind', 'insumo',
                                                'cycle_id', :'cy', 'phase_code', '40', 'qty', 240, 'unit_cost', 10)))))->>'id' as d4 \gset
select confirm_feed_issue(:'d4', '{"HIELO": 100000}') is not null as ok;

-- Mortalidad anormal el 6 de diciembre: 50.000 animales.
\set ON_ERROR_STOP off
select corrida_mortalidad(:'cy', jsonb_build_object('date', '2026-12-06', 'animals', 50000));
select corrida_mortalidad(:'cy', jsonb_build_object('date', '2026-12-06', 'animals', 5000000, 'reason', 'x'));
\set ON_ERROR_STOP on
select corrida_mortalidad(:'cy', jsonb_build_object('date', '2026-12-06', 'animals', 50000, 'reason', 'Mancha blanca')) as m1 \gset
reset role;
select set_config('t.m1', :'m1', false) is not null as ok;
do $$ declare a record; e record; pop bigint := 1150000 - round(9000 * 453.59237 / 15); begin
  select * into a from corrida_ajustes where id = current_setting('t.m1')::uuid;
  if a.population <> pop then raise exception 'FALLO: población para la mortalidad % (esperado %)', a.population, pop; end if;
  if exists (select 1 from corrida_ajuste_lineas where ajuste_id = a.id and stage = '40') then raise exception 'FALLO: la mortalidad no toca .40'; end if;
  select * into e from accounting_entries where source = 'ajuste_corrida' and source_id = a.id;
  if e.status <> 'listo' or e.total_debit <> a.amount or e.doc <> 'MOR-000001' then raise exception 'FALLO: diario de mortalidad (% % %)', e.status, e.total_debit, e.doc; end if;
  if (select account_code || ' ' || right(cost_center_code, 3) from accounting_entry_lines where entry_id = e.id and debit > 0) <> '5.1.03.01.001 .90' then
    raise exception 'FALLO: debe de la mortalidad'; end if;
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);

-- Cosecha final: 30.000 lb a 26 g. Se lleva todo lo que queda.
insert into harvests(company_id, cycle_id, date, pounds, avg_weight_g, harvest_type) values (:'company_a', :'cy', '2026-12-09', 30000, 26, 'final') returning id as h2 \gset
\set ON_ERROR_STOP off
insert into harvests(company_id, cycle_id, date, pounds, avg_weight_g, harvest_type) values (:'company_a', :'cy', '2026-12-09', 100, 26, 'final');
insert into harvests(company_id, cycle_id, date, pounds, avg_weight_g, harvest_type, population_est) values (:'company_a', :'cy', '2026-12-10', 100, 26, 'raleo', 100000);
\set ON_ERROR_STOP on
reset role;
select set_config('t.h2', :'h2', false) is not null as ok;
do $$ declare cy uuid := current_setting('t.cy')::uuid; tot numeric; e record; begin
  select sum(m.amount) into tot from cost_movements m join cost_centers c on c.id = m.cost_center_id join cost_centers k on k.cycle_id = cy
   where c.id = k.id or c.path like k.path || '.%';
  if tot <> 49400 then raise exception 'FALLO: costo total de la corrida % (esperado 49.400)', tot; end if;
  if (select sum(cost) from harvests where cycle_id = cy and voided_at is null) + (select amount from corrida_ajustes where id = current_setting('t.m1')::uuid) <> tot then
    raise exception 'FALLO: cosechas + mortalidad deben sumar el costo de la corrida'; end if;
  if exists (select 1 from corrida_saldos(cy, null, null, null) where saldo <> 0) then
    raise exception 'FALLO: después de la final todos los centros quedan en cero (%)', (select string_agg(stage || '=' || saldo, ',') from corrida_saldos(cy, null, null, null)); end if;
  select * into e from accounting_entries where source = 'cosecha' and source_id = current_setting('t.h2')::uuid;
  if e.status <> 'listo' or e.total_debit <> e.total_credit then raise exception 'FALLO: diario de la final'; end if;
  if (select account_code from accounting_entry_lines where entry_id = e.id and debit > 0) <> '1.1.07.01.001' then raise exception 'FALLO: entero a 1.1.07.01.001'; end if;
  if (select count(*) from harvests where cycle_id = cy) <> 2 then raise exception 'FALLO: segunda final o raleo después de la final no deben grabar'; end if;
end $$;

-- Costo que llega después de la final y cierre de la corrida: ajuste de cierre a costo de ventas (cuenta por elegir).
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', '2026-12-10',
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'CAL', 'item_name', 'Cal', 'unit', 'kg', 'unit_name', 'KG', 'kind', 'insumo',
                                                'cycle_id', :'cy', 'phase_code', '30', 'qty', 10, 'unit_cost', 10)))))->>'id' as d5 \gset
select confirm_feed_issue(:'d5', '{"CAL": 100000}') is not null as ok;
reset role;
-- Sin cuenta de costo de ventas el ajuste queda incompleto (la cuenta por defecto es 5.1.01.01.001).
update inventory_settings set close_account = null, close_name = null where company_id = :'company_a';
update cycles set closed_at = '2026-12-10' where id = :'cy';
do $$ declare a record; e record; begin
  select * into a from corrida_ajustes where cycle_id = current_setting('t.cy')::uuid and kind = 'cierre' and status = 'activo';
  if a.amount <> 100 then raise exception 'FALLO: ajuste de cierre (%)', a.amount; end if;
  select * into e from accounting_entries where source = 'ajuste_corrida' and source_id = a.id;
  if e.status <> 'incompleto' or e.missing not like 'Elige la cuenta de costo de ventas%' then raise exception 'FALLO: cierre sin cuenta (% %)', e.status, e.missing; end if;
end $$;
update inventory_settings set close_account = '5.1.01.01.001', close_name = 'COSTO DE VENTAS CAMARÓN ENTERO' where company_id = :'company_a';
do $$ begin
  if (select h.close from harvest_accounts((select id from companies where name = 'Camaronera B')) h) <> '5.1.01.01.001' then raise exception 'FALLO: cuenta de cierre por defecto'; end if;
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select accounting_rebuild(:'company_a', '2026-12-01', '2026-12-31') > 0 as ok;
reset role;
do $$ declare e record; begin
  select e2.* into e from accounting_entries e2 join corrida_ajustes a on a.id = e2.source_id
   where e2.source = 'ajuste_corrida' and a.kind = 'cierre' and a.cycle_id = current_setting('t.cy')::uuid;
  if e.status <> 'listo' or e.doc <> 'CIE-000001' then raise exception 'FALLO: cierre con cuenta (% %)', e.status, e.doc; end if;
  if (select account_code || ' ' || right(cost_center_code, 3) || ' ' || debit from accounting_entry_lines where entry_id = e.id and debit > 0) <> '5.1.01.01.001 .50 100.00' then
    raise exception 'FALLO: debe del cierre'; end if;
end $$;
-- Reabrir anula el cierre.
update cycles set closed_at = null where id = :'cy';
do $$ begin
  if exists (select 1 from corrida_ajustes where cycle_id = current_setting('t.cy')::uuid and kind = 'cierre' and status = 'activo') then raise exception 'FALLO: reabrir anula el cierre'; end if;
end $$;

-- Anular el raleo: la final (sin exportar) se vuelve a valorar y se lleva también lo del raleo.
update harvests set voided_at = now(), void_reason = 'prueba' where id = :'h1';
do $$ declare cy uuid := current_setting('t.cy')::uuid; begin
  if (select status from accounting_entries where source_id = current_setting('t.h1')::uuid) <> 'anulado' then raise exception 'FALLO: diario del raleo anulado'; end if;
  if (select cost from harvests where id = current_setting('t.h2')::uuid) + (select amount from corrida_ajustes where id = current_setting('t.m1')::uuid) <> 49500 then
    raise exception 'FALLO: la final se lleva todo tras anular el raleo (%)', (select cost from harvests where id = current_setting('t.h2')::uuid); end if;
end $$;

-- Diario exportado: la cosecha ya no cambia.
update accounting_entries set exported_at = now() where source = 'cosecha' and source_id = :'h2';
\set ON_ERROR_STOP off
update harvests set pounds = 1 where id = :'h2';
\set ON_ERROR_STOP on
do $$ begin
  if (select pounds from harvests where id = current_setting('t.h2')::uuid) <> 30000 then raise exception 'FALLO: cosecha con diario exportado cambió'; end if;
end $$;

-- Las cosechas históricas y sus diarios siguen igual.
select set_config('t.legacy_n', :'legacy_n', false) is not null as ok, set_config('t.legacy_e', :'legacy_e', false) is not null as ok2;
do $$ begin
  if (select count(*) from harvests where legacy) <> current_setting('t.legacy_n')::int then raise exception 'FALLO: históricas'; end if;
  if (select count(*) from accounting_entries e join harvests h on h.id = e.source_id where e.source = 'cosecha' and h.legacy) <> current_setting('t.legacy_e')::int then
    raise exception 'FALLO: diarios de cosechas históricas'; end if;
end $$;

-- Aviso antes de la final.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select cosecha_avisos(:'cy2', current_date) ? 'saldo_cif' as ok;
reset role;
\echo 'cosecha_test OK'
