\set ON_ERROR_STOP on
-- 0037: prorrateo de los descargos sin centro de costo. Corre después de prorratea_test.sql.

reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
select id as wh from warehouses where company_id = :'company_a' limit 1 \gset
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', current_date,
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'GASO', 'item_name', 'Diésel', 'unit', 'kg', 'unit_name', 'GALON', 'qty', 10, 'unit_cost', 10.01, 'kind', 'insumo'))))->>'id') as d1 \gset
select confirm_feed_issue(:'d1', '{"GASO": 50}') is not null as ok;
select issue_line_id as l1 from prorrateo_pendientes where issue_id = :'d1' \gset
select set_config('t.d1', :'d1', false) is not null as ok;
select set_config('t.l1', :'l1', false) is not null as ok;

-- Vista previa: reparte 100,10 entre las corridas sembradas abiertas.
select (prorrateo_vista(:'company_a', jsonb_build_object('date', current_date, 'basis', 'iguales', 'line_ids', jsonb_build_array(:'l1')))) as vista \gset
select set_config('t.vista', :'vista', false) is not null as ok;
reset role;
do $$ declare v jsonb := current_setting('t.vista')::jsonb; begin
  if (v->>'total')::numeric <> 100.10 then raise exception 'FALLO: total de la vista (%)', v; end if;
  if jsonb_array_length(v->'destinos') = 0 then raise exception 'FALLO: la vista no tiene corridas'; end if;
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select prorratear(:'company_a', jsonb_build_object('date', current_date, 'basis', 'iguales', 'stage', '30', 'note', 'Diésel bombeo',
  'line_ids', jsonb_build_array(:'l1'))) as pid \gset
select set_config('t.pid', :'pid', false) is not null as ok;
reset role;
do $$
declare pid uuid := current_setting('t.pid')::uuid; eid uuid;
begin
  if exists (select 1 from prorrateo_pendientes where issue_line_id = current_setting('t.l1')::uuid) then raise exception 'FALLO: sigue pendiente'; end if;
  if (select sum(amount) from cost_movements where source_type = 'prorrateo' and source_id = pid) <> 100.10 then raise exception 'FALLO: costo repartido'; end if;
  if (select sum(amount) from prorrateo_lineas where prorrateo_id = pid) <> 100.10 then raise exception 'FALLO: líneas'; end if;
  if exists (select 1 from cost_movements m join cost_centers c on c.id = m.cost_center_id where m.source_type = 'prorrateo' and m.source_id = pid and c.code <> '30') then raise exception 'FALLO: etapa'; end if;
  select id into eid from accounting_entries where source = 'prorrateo' and source_id = pid;
  if eid is null then raise exception 'FALLO: sin diario de prorrateo'; end if;
  if (select status from accounting_entries where id = eid) <> 'listo' then raise exception 'FALLO: diario (%)', (select missing from accounting_entries where id = eid); end if;
  if exists (select 1 from accounting_entry_lines where entry_id = eid and debit > 0 and cost_center_code is null) then raise exception 'FALLO: debe sin centro'; end if;
  -- Regla 0038: debe 1.2.03.01.001 con centro; haber la cuenta transitoria del producto sin centro.
  if exists (select 1 from accounting_entry_lines where entry_id = eid and debit > 0 and account_code <> '1.2.03.01.001') then raise exception 'FALLO: contrapartida del debe'; end if;
  if (select count(*) from accounting_entry_lines where entry_id = eid and credit > 0) <> 1 then raise exception 'FALLO: una sola línea de haber'; end if;
  if (select sum(credit) from accounting_entry_lines where entry_id = eid and account_code = '5.1.01.01.001' and cost_center_code is null) <> 100.10 then raise exception 'FALLO: haber'; end if;
  if (select description from accounting_entries where id = eid) not like 'Prorrateo PRO-%partes iguales%Diésel bombeo' then raise exception 'FALLO: concepto (%)', (select description from accounting_entries where id = eid); end if;
end $$;

-- No se prorratea dos veces; el descargo no se anula mientras el prorrateo esté vigente.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
\set ON_ERROR_STOP off
select prorratear(:'company_a', jsonb_build_object('basis', 'iguales', 'line_ids', jsonb_build_array(:'l1')));
select void_feed_issue(:'d1', 'prueba');
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if (select count(*) from prorrateos where status = 'aplicado') <> 1 then raise exception 'FALLO: prorrateó dos veces'; end if;
  if (select status from feed_issues where id = current_setting('t.d1')::uuid) <> 'confirmado' then raise exception 'FALLO: anuló un descargo prorrateado'; end if;
end $$;

-- Anular el prorrateo: vuelve a pendiente, sale el costo, diario anulado; luego el descargo se anula.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select anular_prorrateo(:'pid', 'parámetros equivocados');
select void_feed_issue(:'d1', 'prueba');
reset role;
do $$ declare pid uuid := current_setting('t.pid')::uuid; begin
  if exists (select 1 from cost_movements where source_type = 'prorrateo' and source_id = pid) then raise exception 'FALLO: el costo sigue'; end if;
  if (select status from accounting_entries where source = 'prorrateo' and source_id = pid) <> 'anulado' then raise exception 'FALLO: diario no anulado'; end if;
  if (select status from feed_issues where id = current_setting('t.d1')::uuid) <> 'anulado' then raise exception 'FALLO: descargo no anulado'; end if;
  if exists (select 1 from prorrateo_pendientes where issue_line_id = current_setting('t.l1')::uuid) then raise exception 'FALLO: descargo anulado sigue pendiente'; end if;
end $$;
\echo 'prorrateo_test OK'
