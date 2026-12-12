\set ON_ERROR_STOP on
-- 0049: la cosecha entra al ERP como ingreso de producción 005. Corre después de cosecha_test.sql.

reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
select id as wh from warehouses where company_id = :'company_a' limit 1 \gset
update memberships set cedula = '0924973191' where company_id = :'company_a' and user_id = '00000000-0000-0000-0000-00000000000a';
do $$ begin
  if exists (select 1 from erp_inventory_sync where source = 'cosecha') then raise exception 'FALLO: cosechas anteriores a 0049 en la bitácora'; end if;
  if (select harvest_item_code_cola || '|' || erp_ing_mode || '|' || erp_ing_tran || '|' || harvest_warehouse_code
        from inventory_settings where company_id = (select id from companies where name = 'Camaronera A')) <> '001-VTA-CAM-CAM-0002|vista_previa|005|4' then
    raise exception 'FALLO: ajustes por defecto'; end if;
end $$;
-- coherencia_test dejó otro producto entero (CAM01): se usa el de Freddy.
update inventory_settings set harvest_item_code = '001-VTA-CAM-CAM-0001' where company_id = :'company_a';
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);

insert into farms(company_id, code, name) values (:'company_a', '64', 'Camaronera 64') returning id as f64 \gset
insert into ponds(company_id, farm_id, name, hectares) values (:'company_a', :'f64', 'P01', 10) returning id as p1 \gset
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'p1', '2026-10-01') returning id as cy \gset
update cycles set stocking_date = '2026-10-05', larvae_stocked = 1500000, larvae_cost = 4000 where id = :'cy';
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', '2026-11-20',
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'BAL35', 'item_name', 'Balanceado 35%', 'unit', 'saco', 'kind', 'alimento',
                                                'cycle_id', :'cy', 'qty', 1000, 'kg', 25000, 'unit_cost', 26)))))->>'id' as d1 \gset
select confirm_feed_issue(:'d1', '{"BAL35": 100000}') is not null as ok;
insert into samplings(company_id, cycle_id, date, avg_weight_g, estimated_population) values (:'company_a', :'cy', '2026-12-01', 15, 1150000);

-- Raleo entero de 9.000 lb: entra a la bitácora como cosecha pendiente, con los datos del ingreso 005.
insert into harvests(company_id, cycle_id, date, pounds, avg_weight_g, harvest_type, presentation)
  values (:'company_a', :'cy', '2026-12-02', 9000, 15, 'raleo', 'entero') returning id as h1 \gset
select id as s1 from erp_inventory_sync where harvest_id = :'h1' \gset
select erp_inv_pending(:'company_a', :'s1') as pend \gset
reset role;
select set_config('t.h1', :'h1', false) is not null as ok, set_config('t.pend', :'pend', false) is not null as ok2, set_config('t.cy', :'cy', false) is not null as ok3;
do $$
declare p jsonb := current_setting('t.pend')::jsonb -> 0; h harvests;
begin
  select * into h from harvests where id = current_setting('t.h1')::uuid;
  if (select status || '|' || source || '|' || created_cedula || '|' || reference from erp_inventory_sync where harvest_id = h.id)
     <> 'pendiente|cosecha|0924973191|ACUIMACHALA ' || harvest_label(h.doc_number) then raise exception 'FALLO: bitácora de la cosecha'; end if;
  if p->>'tipo' <> 'ingreso' or p->>'transaccion' <> '005' or p->>'bodega' <> '4' or p->>'fecha' <> '2026-12-02' or p->>'cedula' <> '0924973191'
     or p->>'observacion' not like 'Cosecha raleo COS-% · Camaronera 64 · P01 · 9%000.00 lb entero' then raise exception 'FALLO: cabecera %', p; end if;
  if p->'lineas'->0->>'producto' <> '001-VTA-CAM-CAM-0001' or (p->'lineas'->0->>'cantidad')::numeric <> 9000
     or (p->'lineas'->0->>'total')::numeric <> h.cost or h.cost is null or h.cost <= 0
     or p->'lineas'->0->>'cuenta' <> '1.1.07.01.001' or p->'lineas'->0->>'centro' <> stage_center_code(h.cycle_id, '40')
     or p->'lineas'->0->>'centro' not like '1.64.001.%.40' then raise exception 'FALLO: línea %', p->'lineas'; end if;
end $$;

-- Grabado en el ERP: el costo queda fijo y la cosecha no se cambia ni se anula sin anularla allá.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select erp_inv_result(:'company_a', :'s1', '{"estado":"enviado","mensaje":"ok","transaccion":"005","num_comp":5000,"num_sec":"00000010","total":1,"lineas":[]}');
select cost as cost1 from harvests where id = :'h1' \gset
\set ON_ERROR_STOP off
update harvests set pounds = 8000 where id = :'h1';
update harvests set voided_at = now(), void_reason = 'x' where id = :'h1';
\set ON_ERROR_STOP on
-- Un descargo con fecha anterior al raleo no cambia su costo (ya está en el ERP); la final se lleva el resto.
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', '2026-11-25',
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'BAL35', 'item_name', 'Balanceado 35%', 'unit', 'saco', 'kind', 'alimento',
                                                'cycle_id', :'cy', 'qty', 100, 'kg', 2500, 'unit_cost', 26)))))->>'id' as d2 \gset
select confirm_feed_issue(:'d2', '{"BAL35": 100000}') is not null as ok;
insert into harvests(company_id, cycle_id, date, pounds, avg_weight_g, harvest_type, presentation)
  values (:'company_a', :'cy', '2026-12-20', 30000, 20, 'final', 'cola') returning id as h2 \gset
reset role;
select set_config('t.cost1', :'cost1', false) is not null as ok, set_config('t.h2', :'h2', false) is not null as ok2;
do $$ begin
  if (select pounds || '|' || (voided_at is null) || '|' || cost from harvests where id = current_setting('t.h1')::uuid)
     <> '9000.00|true|' || current_setting('t.cost1') then raise exception 'FALLO: cosecha en el ERP cambió'; end if;
  if (select cost from harvests where id = current_setting('t.h1')::uuid) + (select cost from harvests where id = current_setting('t.h2')::uuid) <> 4000 + 26000 + 2600 then
    raise exception 'FALLO: la final se lleva el resto (%)', (select cost from harvests where id = current_setting('t.h2')::uuid); end if;
  if (erp_inv_payload((select id from erp_inventory_sync where harvest_id = current_setting('t.h2')::uuid))->'lineas'->0->>'producto') <> '001-VTA-CAM-CAM-0002'
     or (erp_inv_payload((select id from erp_inventory_sync where harvest_id = current_setting('t.h2')::uuid))->'lineas'->0->>'cuenta') <> '1.1.07.01.002' then
    raise exception 'FALLO: cola va al producto y la cuenta de cola'; end if;
  -- El costo del ingreso lo pone la app: no se relee del ERP.
  if exists (select 1 from jsonb_array_elements(erp_inv_cost_targets((select id from companies where name = 'Camaronera A'))) x
              where x->>'sync_id' = (select id::text from erp_inventory_sync where harvest_id = current_setting('t.h1')::uuid)) then
    raise exception 'FALLO: cosecha en la relectura de costos'; end if;
end $$;

-- Anular: campo no puede; la administración sí, después de anularla en el ERP.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000c', false);
\set ON_ERROR_STOP off
select erp_inv_harvest_void_check(:'h1', 'error de libras');
\set ON_ERROR_STOP on
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select erp_inv_harvest_void_check(:'h1', 'error de libras') = :'s1'::uuid as ok;
select erp_inv_harvest_void_check(:'h2', 'x') is null as ok;
select erp_inv_voided(:'company_a', :'s1', '{"estado":"anulado","mensaje":"Anulado en el ERP"}');
update harvests set voided_at = now(), void_reason = 'error de libras' where id = :'h1';
\set ON_ERROR_STOP off
update harvests set voided_at = null where id = :'h1';
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if (select status || '|' || message from erp_inventory_sync where harvest_id = current_setting('t.h1')::uuid) <> 'anulado|Anulada en la app y en el ERP' then
    raise exception 'FALLO: bitácora tras anular'; end if;
  if (select voided_at is null from harvests where id = current_setting('t.h1')::uuid) then raise exception 'FALLO: se reactivó una cosecha anulada en el ERP'; end if;
  -- Sin el raleo, la final (aún no enviada) se lleva todo.
  if (select cost from harvests where id = current_setting('t.h2')::uuid) <> 32600 then raise exception 'FALLO: revaloración de la final'; end if;
end $$;

-- Anulada antes de enviarse: ya no se envía.
update harvests set voided_at = now(), void_reason = 'prueba' where id = :'h2';
do $$ begin
  if (select status from erp_inventory_sync where harvest_id = current_setting('t.h2')::uuid) <> 'anulado' then raise exception 'FALLO: final anulada sigue pendiente'; end if;
end $$;
\echo 'cosecha_erp_test OK'
