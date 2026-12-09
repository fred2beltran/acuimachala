\set ON_ERROR_STOP on
-- 0042: descargos al ERP (saeminv/saedmov): bitácora, datos que van y resultado.

reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
select id as wh, erp_code as wh_code from warehouses where company_id = :'company_a' limit 1 \gset
update memberships set cedula = '0924973191' where company_id = :'company_a' and user_id = '00000000-0000-0000-0000-00000000000a';
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);

-- Un descargo grabado entra a la bitácora como pendiente, con la cédula de quien lo grabó.
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', '2026-12-09', 'notes', 'Gasolina bombas',
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'GASO', 'item_name', 'Gasolina', 'unit', 'kg', 'unit_name', 'GALON', 'qty', 4, 'unit_cost', 4.5, 'kind', 'insumo'))))->>'id') as e1 \gset
select confirm_feed_issue(:'e1', '{"GASO": 50}') is not null as ok;
select id as s1 from erp_inventory_sync where issue_id = :'e1' \gset
select erp_inv_pending(:'company_a', :'s1') as pend \gset
reset role;
select set_config('t.e1', :'e1', false) is not null as ok;
select set_config('t.pend', :'pend', false) is not null as ok;
select set_config('t.wh', :'wh_code', false) is not null as ok;
do $$
declare p jsonb := current_setting('t.pend')::jsonb -> 0;
begin
  if (select status || '|' || created_cedula from erp_inventory_sync where issue_id = current_setting('t.e1')::uuid) <> 'pendiente|0924973191' then
    raise exception 'FALLO: bitácora al grabar'; end if;
  if p->>'referencia' not like 'ACUIMACHALA DA-%' or p->>'fecha' <> '2026-12-09' or p->>'bodega' <> current_setting('t.wh')
     or p->>'cedula' <> '0924973191' or p->>'observacion' <> 'Gasolina bombas' then raise exception 'FALLO: cabecera %', p; end if;
  if (p->'lineas'->0->>'producto') <> 'GASO' or (p->'lineas'->0->>'cantidad')::numeric <> 4 or (p->'lineas'->0->>'cuenta') <> '1.1.03.01.002'
     or (p->'lineas'->0->'centro') <> 'null'::jsonb then raise exception 'FALLO: línea %', p->'lineas'; end if;
end $$;

-- Error de datos: sigue pendiente de reintento y el descargo no cambia.
set role authenticated;
select erp_inv_result(:'company_a', :'s1', '{"estado":"error","mensaje":"no alcanza el stock"}');
-- Integrado al ERP: el descargo sigue Grabado (0043) con el número del egreso, y no se anula sin anularlo allá.
select erp_inv_result(:'company_a', :'s1', '{"estado":"enviado","mensaje":"ok","transaccion":"C001","num_comp":98765,"num_sec":"000123","total":18,"lineas":[{"producto":"GASO","saldo_nuevo":46}]}');
\set ON_ERROR_STOP off
select void_feed_issue(:'e1', 'ya no');
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if (select status || '|' || attempts || '|' || erp_num_comp || '|' || erp_num_sec || '|' || erp_total from erp_inventory_sync where issue_id = current_setting('t.e1')::uuid)
     <> 'enviado|2|98765|000123|18.00' then raise exception 'FALLO: resultado en bitácora'; end if;
  if (select status || '|' || erp_doc from feed_issues where id = current_setting('t.e1')::uuid) <> 'confirmado|C001 000123 · comp. 98765' then
    raise exception 'FALLO: integrado al ERP sigue Grabado con el número del egreso'; end if;
  if (select count(*) from erp_inventory_sync where issue_id = current_setting('t.e1')::uuid and status = 'pendiente') <> 0 then raise exception 'FALLO'; end if;
end $$;

-- Anulado en el ERP: ahora sí se anula en la app, y la bitácora lo dice.
set role authenticated;
select erp_inv_void_check(:'e1', 'piscina equivocada') = :'s1'::uuid as check_ok \gset
select erp_inv_voided(:'company_a', :'s1', '{"estado":"anulado","mensaje":"Anulado en el ERP: comprobante 98765"}');
select void_feed_issue(:'e1', 'piscina equivocada');
reset role;
\if :check_ok
\else
  \echo 'FALLO: erp_inv_void_check'
  select 1/0;
\endif
do $$ begin
  if (select status from feed_issues where id = current_setting('t.e1')::uuid) <> 'anulado' then raise exception 'FALLO: anular tras el ERP'; end if;
  if (select status || '|' || message || '|' || (erp_voided_at is not null) from erp_inventory_sync where issue_id = current_setting('t.e1')::uuid)
     <> 'anulado|Anulado en la app y en el ERP|true' then raise exception 'FALLO: bitácora tras anular'; end if;
end $$;

-- Anulado antes de enviarse: ya no se envía.
set role authenticated;
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', '2026-12-09',
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'GASO', 'item_name', 'Gasolina', 'unit', 'kg', 'unit_name', 'GALON', 'qty', 1, 'unit_cost', 4.5, 'kind', 'insumo'))))->>'id') as e2 \gset
select confirm_feed_issue(:'e2', '{"GASO": 50}') is not null as ok;
select void_feed_issue(:'e2', 'error de digitación');
select jsonb_array_length(erp_inv_pending(:'company_a', (select id from erp_inventory_sync where issue_id = :'e2'))) as n2 \gset
reset role;
select set_config('t.e2', :'e2', false) is not null as ok;
do $$ begin
  if (select status from erp_inventory_sync where issue_id = current_setting('t.e2')::uuid) <> 'anulado' then raise exception 'FALLO: anulado antes de enviar'; end if;
end $$;
\if :n2
  \echo 'FALLO: un anulado sigue pendiente'
  select 1/0;
\endif

-- Siembra con larva del ERP: entra al sembrar, con el centro de la etapa 20 y la cuenta de siembra.
reset role;
insert into product_accounts(company_id, product_code, movement, debit_account, credit_account)
values (:'company_a', 'LARVA12', 'siembra', '1.2.03.01.001', '1.1.03.01.009') on conflict (company_id, product_code, movement) do nothing;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
insert into farms(company_id, code, name) values (:'company_a', '71', 'Camaronera Setenta y uno') returning id as farm71 \gset
insert into ponds(company_id, farm_id, name, hectares) values (:'company_a', :'farm71', 'P01', 5) returning id as p71 \gset
insert into cycles(company_id, pond_id, start_date, stocking_date, larvae_stocked, larvae_warehouse_id, larvae_item_code, larvae_item_name, larvae_qty, larvae_unit_cost, larvae_cost)
values (:'company_a', :'p71', '2026-12-09', '2026-12-09', 500000, :'wh', 'LARVA12', 'Larva PL12', 500000, 0.002, 1000) returning id as cy71 \gset
select id as s3 from erp_inventory_sync where cycle_id = :'cy71' \gset
select erp_inv_pending(:'company_a', :'s3') as pend3 \gset
reset role;
select set_config('t.pend3', :'pend3', false) is not null as ok;
do $$
declare p jsonb := current_setting('t.pend3')::jsonb -> 0;
begin
  if p->>'source' <> 'siembra' or p->>'referencia' <> 'ACUIMACHALA SIEMBRA 1.71.001.2612' or p->>'fecha' <> '2026-12-09' then raise exception 'FALLO: siembra cabecera %', p; end if;
  if (p->'lineas'->0->>'producto') <> 'LARVA12' or (p->'lineas'->0->>'cantidad')::numeric <> 500000 or (p->'lineas'->0->>'cuenta') <> '1.1.03.01.009'
     or (p->'lineas'->0->>'centro') <> '1.71.001.2612.20' then raise exception 'FALLO: siembra línea %', p->'lineas'; end if;
end $$;
-- Ya en el ERP: la larva no se cambia y la corrida no se anula.
set role authenticated;
select erp_inv_result(:'company_a', :'s3', '{"estado":"enviado","transaccion":"C001","num_comp":98766,"num_sec":"000124","total":1000}');
\set ON_ERROR_STOP off
update cycles set larvae_qty = 1 where id = :'cy71';
delete from cycles where id = :'cy71';
\set ON_ERROR_STOP on
reset role;
select set_config('t.cy71', :'cy71', false) is not null as ok;
do $$ begin
  if (select larvae_qty from cycles where id = current_setting('t.cy71')::uuid) <> 500000 then raise exception 'FALLO: cambió la larva ya enviada'; end if;
end $$;

-- Otra empresa no ve ni cambia la bitácora.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
select count(*) as visibles from erp_inventory_sync \gset
\set ON_ERROR_STOP off
select erp_inv_result(:'company_a', (select id from erp_inventory_sync limit 1), '{"estado":"enviado"}');
\set ON_ERROR_STOP on
reset role;
\if :visibles
  \echo 'FALLO: otra empresa ve la bitácora'
  select 1/0;
\endif
\echo 'descargos_erp_test OK'
