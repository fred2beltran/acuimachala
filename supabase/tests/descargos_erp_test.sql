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
select erp_inv_pending(:'company_a', :'e1') as pend \gset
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
select erp_inv_result(:'company_a', :'e1', '{"estado":"error","mensaje":"no alcanza el stock"}');
-- Grabado en el ERP: el descargo pasa a Contabilizado con el número del egreso.
select erp_inv_result(:'company_a', :'e1', '{"estado":"enviado","mensaje":"ok","transaccion":"C001","num_comp":98765,"num_sec":"000123","total":18,"lineas":[{"producto":"GASO","saldo_nuevo":46}]}');
\set ON_ERROR_STOP off
select void_feed_issue(:'e1', 'ya no');
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if (select status || '|' || attempts || '|' || erp_num_comp || '|' || erp_num_sec || '|' || erp_total from erp_inventory_sync where issue_id = current_setting('t.e1')::uuid)
     <> 'enviado|2|98765|000123|18.00' then raise exception 'FALLO: resultado en bitácora'; end if;
  if (select status || '|' || erp_doc from feed_issues where id = current_setting('t.e1')::uuid) <> 'contabilizado|C001 000123 · comp. 98765' then
    raise exception 'FALLO: descargo contabilizado'; end if;
  if (select count(*) from erp_inventory_sync where issue_id = current_setting('t.e1')::uuid and status = 'pendiente') <> 0 then raise exception 'FALLO'; end if;
end $$;

-- Anulado antes de enviarse: ya no se envía.
set role authenticated;
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', '2026-12-09',
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'GASO', 'item_name', 'Gasolina', 'unit', 'kg', 'unit_name', 'GALON', 'qty', 1, 'unit_cost', 4.5, 'kind', 'insumo'))))->>'id') as e2 \gset
select confirm_feed_issue(:'e2', '{"GASO": 50}') is not null as ok;
select void_feed_issue(:'e2', 'error de digitación');
select jsonb_array_length(erp_inv_pending(:'company_a', :'e2')) as n2 \gset
reset role;
select set_config('t.e2', :'e2', false) is not null as ok;
do $$ begin
  if (select status from erp_inventory_sync where issue_id = current_setting('t.e2')::uuid) <> 'anulado' then raise exception 'FALLO: anulado antes de enviar'; end if;
end $$;
\if :n2
  \echo 'FALLO: un anulado sigue pendiente'
  select 1/0;
\endif

-- Otra empresa no ve ni cambia la bitácora.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
select count(*) as visibles from erp_inventory_sync \gset
\set ON_ERROR_STOP off
select erp_inv_result(:'company_a', :'e2', '{"estado":"enviado"}');
\set ON_ERROR_STOP on
reset role;
\if :visibles
  \echo 'FALLO: otra empresa ve la bitácora'
  select 1/0;
\endif
\echo 'descargos_erp_test OK'
