\set ON_ERROR_STOP on
-- 0044: el costo recalculado por el ERP se trae a la app. Corre después de descargos_erp_test.sql (usa su siembra cy71).

reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
select id as wh from warehouses where company_id = :'company_a' limit 1 \gset
select c.id as cy71 from cycles c join ponds p on p.id = c.pond_id join farms f on f.id = p.farm_id
 where f.code = '71' and c.company_id = :'company_a' \gset
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);

-- Descargo con alimento a la corrida y diésel que se prorratea; el diésel se prorratea y el descargo se graba en el ERP.
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', '2026-12-09',
  'lines', jsonb_build_array(
    jsonb_build_object('item_code', 'BAL-35', 'item_name', 'Balanceado 35', 'unit', 'saco', 'unit_name', 'SACO', 'qty', 10, 'kg', 250, 'unit_cost', 30, 'kind', 'alimento', 'cycle_id', :'cy71', 'phase_code', '30'),
    jsonb_build_object('item_code', 'GASO', 'item_name', 'Diésel', 'unit', 'kg', 'unit_name', 'GALON', 'qty', 10, 'unit_cost', 10, 'kind', 'insumo'))))->>'id') as d1 \gset
select confirm_feed_issue(:'d1', '{"BAL-35": 100, "GASO": 50}') is not null as ok;
select prorratear(:'company_a', jsonb_build_object('date', '2026-12-09', 'basis', 'iguales', 'stage', '30',
  'line_ids', (select jsonb_agg(issue_line_id) from prorrateo_pendientes where issue_id = :'d1'))) as pid \gset
select id as s1, reference as ref1 from erp_inventory_sync where issue_id = :'d1' \gset
select erp_inv_result(:'company_a', :'s1', '{"estado":"enviado","transaccion":"C001","num_comp":98800,"num_sec":"000130","total":400}');
select jsonb_array_length(erp_inv_cost_targets(:'company_a')) > 0 as hay_objetivos \gset
\if :hay_objetivos
\else
  \echo 'FALLO: erp_inv_cost_targets vacío'
  select 1/0;
\endif

-- Sin cambios: no toca nada.
select erp_inv_cost_apply(:'company_a', jsonb_build_array(jsonb_build_object('num_comp', 98800, 'referencia', :'ref1', 'encontrado', true, 'estado', '1',
  'lineas', '[{"linea":1,"producto":"BAL-35","costo":30,"total":300},{"linea":2,"producto":"GASO","costo":10,"total":100}]'::jsonb)))->>'cambiados' as c0 \gset
\if :c0
  \echo 'FALLO: cambió sin diferencia de costo'
  select 1/0;
\endif

-- El ERP recalculó: BAL-35 a 31,5 y diésel a 11.
select erp_inv_cost_apply(:'company_a', jsonb_build_array(jsonb_build_object('num_comp', 98800, 'referencia', :'ref1', 'encontrado', true, 'estado', '1',
  'lineas', '[{"linea":2,"producto":"GASO","costo":11,"total":110},{"linea":1,"producto":"BAL-35","costo":31.5,"total":315}]'::jsonb))) as r1 \gset
reset role;
select set_config('t.d1', :'d1', false) is not null as ok;
select set_config('t.s1', :'s1', false) is not null as ok;
select set_config('t.pid', :'pid', false) is not null as ok;
select set_config('t.r1', :'r1', false) is not null as ok;
do $$
declare d uuid := current_setting('t.d1')::uuid; pid uuid := current_setting('t.pid')::uuid; r jsonb := current_setting('t.r1')::jsonb;
begin
  if (r->>'cambiados')::int <> 1 or (r->>'lineas')::int <> 2 then raise exception 'FALLO: resumen %', r; end if;
  if (select total from feed_issues where id = d) <> 425 then raise exception 'FALLO: total del descargo %', (select total from feed_issues where id = d); end if;
  if (select cost from feedings f join feed_issue_lines l on l.id = f.issue_line_id where l.issue_id = d) <> 315 then raise exception 'FALLO: costo del alimento'; end if;
  if (select m.amount from cost_movements m join feedings f on f.id = m.source_id and m.source_type = 'feeding' join feed_issue_lines l on l.id = f.issue_line_id where l.issue_id = d) <> 315 then
    raise exception 'FALLO: costo de la etapa'; end if;
  if (select unit_cost from stock_movements where issue_id = d and item_code = 'BAL-35' and kind = 'salida') <> 31.5 then raise exception 'FALLO: kardex'; end if;
  if (select sum(amount) from cost_movements where source_type = 'prorrateo' and source_id = pid) <> 110 then raise exception 'FALLO: costos del prorrateo'; end if;
  if (select sum(amount) from prorrateo_lineas where prorrateo_id = pid) <> 110 or (select total from prorrateos where id = pid) <> 110 then raise exception 'FALLO: reparto del prorrateo'; end if;
  if (select total_credit from accounting_entries where source = 'prorrateo' and source_id = pid) <> 110 then raise exception 'FALLO: diario del prorrateo'; end if;
  if (select total_debit from accounting_entries where source = 'descargo' and source_id = d) <> 425 then raise exception 'FALLO: diario del descargo'; end if;
  if (select count(*) from erp_cost_changes where sync_id = current_setting('t.s1')::uuid and status = 'aplicado') <> 2 then raise exception 'FALLO: registro de cambios'; end if;
  if (select old_unit_cost || '>' || new_unit_cost from erp_cost_changes where sync_id = current_setting('t.s1')::uuid and item_code = 'BAL-35') <> '30.000000>31.500000' then
    raise exception 'FALLO: costo anterior y nuevo'; end if;
  if (select erp_total || '|' || (cost_changed_at is not null) || '|' || coalesce(cost_alert, '-') from erp_inventory_sync where id = current_setting('t.s1')::uuid) <> '425.00|true|-' then
    raise exception 'FALLO: bitácora'; end if;
  if not exists (select 1 from record_history where record_id = d and action = 'costo_erp') then raise exception 'FALLO: historial'; end if;
end $$;

-- Diario del descargo ya exportado: no se recalcula; queda una sola alerta aunque se relea dos veces.
update accounting_entries set exported_at = now() where source = 'descargo' and source_id = :'d1';
set role authenticated;
select erp_inv_cost_apply(:'company_a', jsonb_build_array(jsonb_build_object('num_comp', 98800, 'referencia', :'ref1', 'encontrado', true, 'estado', 'M',
  'lineas', '[{"linea":1,"producto":"BAL-35","costo":32,"total":320},{"linea":2,"producto":"GASO","costo":11,"total":110}]'::jsonb)))->>'alertas' as a1 \gset
select erp_inv_cost_apply(:'company_a', jsonb_build_array(jsonb_build_object('num_comp', 98800, 'referencia', :'ref1', 'encontrado', true, 'estado', 'M',
  'lineas', '[{"linea":1,"producto":"BAL-35","costo":32,"total":320},{"linea":2,"producto":"GASO","costo":11,"total":110}]'::jsonb)))->>'alertas' as a2 \gset
reset role;
do $$ begin
  if (select total from feed_issues where id = current_setting('t.d1')::uuid) <> 425 then raise exception 'FALLO: recalculó con el diario exportado'; end if;
  if (select count(*) from erp_cost_changes where sync_id = current_setting('t.s1')::uuid and status = 'alerta') <> 1 then raise exception 'FALLO: alerta repetida o ausente'; end if;
  if (select cost_alert from erp_inventory_sync where id = current_setting('t.s1')::uuid) not like '%diario del descargo ya se exportó%' then raise exception 'FALLO: motivo'; end if;
  -- Contabilizado en el ERP ('M'): ya no se vuelve a releer.
  if (select cost_final_at from erp_inventory_sync where id = current_setting('t.s1')::uuid) is null then raise exception 'FALLO: contabilizado sigue en relectura'; end if;
  if exists (select 1 from jsonb_array_elements(erp_inv_cost_targets((select company_id from erp_inventory_sync where id = current_setting('t.s1')::uuid))) x
              where x->>'sync_id' = current_setting('t.s1')) then raise exception 'FALLO: objetivo contabilizado'; end if;
end $$;
update accounting_entries set exported_at = null where source = 'descargo' and source_id = :'d1';
update erp_inventory_sync set cost_final_at = null where id = :'s1';

-- Líneas que no cuadran o anulado en el ERP: alerta, sin cambios.
set role authenticated;
select erp_inv_cost_apply(:'company_a', jsonb_build_array(jsonb_build_object('num_comp', 98800, 'referencia', :'ref1', 'encontrado', true, 'estado', '1',
  'lineas', '[{"linea":1,"producto":"OTRO","costo":1,"total":1},{"linea":2,"producto":"GASO","costo":11,"total":110}]'::jsonb)))->>'alertas' as a3 \gset
select erp_inv_cost_apply(:'company_a', jsonb_build_array(jsonb_build_object('num_comp', 98800, 'referencia', :'ref1', 'encontrado', true, 'estado', '0', 'lineas', '[]'::jsonb)))->>'alertas' as a4 \gset
reset role;
do $$ begin
  if (select total from feed_issues where id = current_setting('t.d1')::uuid) <> 425 then raise exception 'FALLO: cambió con líneas distintas'; end if;
  if (select cost_alert from erp_inventory_sync where id = current_setting('t.s1')::uuid) not like 'Anulado en el ERP%' then raise exception 'FALLO: aviso de anulado'; end if;
end $$;

-- Siembra: el costo de la larva sigue al ERP (etapa 20 y diario de la siembra).
select reference as ref3 from erp_inventory_sync where cycle_id = :'cy71' \gset
set role authenticated;
select erp_inv_cost_apply(:'company_a', jsonb_build_array(jsonb_build_object('num_comp', 98766, 'referencia', :'ref3', 'encontrado', true, 'estado', '1',
  'lineas', '[{"linea":1,"producto":"LARVA12","costo":0.0025,"total":1250}]'::jsonb)))->>'cambiados' as c3 \gset
reset role;
select set_config('t.cy71', :'cy71', false) is not null as ok;
do $$ declare cy uuid := current_setting('t.cy71')::uuid; begin
  if (select larvae_unit_cost || '|' || larvae_cost from cycles where id = cy) <> '0.002500|1250.00' then raise exception 'FALLO: costo de larva'; end if;
  if (select amount from cost_movements where source_type = 'stocking' and source_id = cy) <> 1250 then raise exception 'FALLO: costo de la etapa 20'; end if;
  if (select total_debit from accounting_entries where source = 'siembra' and source_id = cy) <> 1250 then raise exception 'FALLO: diario de la siembra'; end if;
end $$;

-- Mes cerrado: alerta.
insert into cost_periods(company_id, period, status) values (:'company_a', '2026-12-01', 'cerrado')
  on conflict (company_id, period) do update set status = 'cerrado';
set role authenticated;
select erp_inv_cost_apply(:'company_a', jsonb_build_array(jsonb_build_object('num_comp', 98766, 'referencia', :'ref3', 'encontrado', true, 'estado', '1',
  'lineas', '[{"linea":1,"producto":"LARVA12","costo":0.003,"total":1500}]'::jsonb)))->>'alertas' as a5 \gset
reset role;
delete from cost_periods where company_id = :'company_a' and period = '2026-12-01';
do $$ begin
  if (select larvae_cost from cycles where id = current_setting('t.cy71')::uuid) <> 1250 then raise exception 'FALLO: recalculó con el mes cerrado'; end if;
end $$;

-- Otra empresa (y el personal que no es administración) no puede.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
\set ON_ERROR_STOP off
select erp_inv_cost_apply(:'company_a', '[]'::jsonb);
\set ON_ERROR_STOP on
select jsonb_array_length(erp_inv_cost_targets(:'company_a')) as otros \gset
reset role;
\if :otros
  \echo 'FALLO: otra empresa ve los egresos'
  select 1/0;
\endif
\echo 'costo_erp_test OK'
