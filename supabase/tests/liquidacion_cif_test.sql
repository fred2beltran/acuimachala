\set ON_ERROR_STOP on
-- 0053: liquidación del CIF de la camaronera a sus corridas (caso de Freddy, 2026-12-14). Usa la camaronera 52 de
-- cuadre_por_cuenta_test.sql (P01 abierta con cosecha final).
reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
select id as wh from warehouses where company_id = :'company_a' limit 1 \gset
select id as f52 from farms where company_id = :'company_a' and code = '52' \gset
select y.id as cy1 from cycles y join ponds p on p.id = y.pond_id where p.farm_id = :'f52' and p.name = 'P01' \gset
select c.id as c903, coalesce(c.erp_code, c.path) as k903 from cost_centers c join cost_centers f on f.farm_id = :'f52'
 where c.company_id = :'company_a' and c.path like f.path || '.903.%' and c.path ~ '\.903\.0001\.01$' \gset
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
-- P02: corrida cerrada este mes, con su cosecha final.
insert into ponds(company_id, farm_id, name, hectares) values (:'company_a', :'f52', 'P02', 5) returning id as p2 \gset
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'p2', '2026-10-20') returning id as cy2 \gset
update cycles set stocking_date = '2026-11-01', larvae_stocked = 300000 where id = :'cy2';
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', '2026-11-10',
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'BAL52', 'item_name', 'Balanceado', 'unit', 'saco', 'kind', 'alimento', 'cycle_id', :'cy2', 'qty', 20, 'kg', 500, 'unit_cost', 30)))))->>'id' as d0 \gset
select confirm_feed_issue(:'d0', '{"BAL52": 1000}') is not null as ok;
insert into harvests(company_id, cycle_id, date, pounds, avg_weight_g, harvest_type, presentation)
  values (:'company_a', :'cy2', '2026-12-05', 900, 16, 'final', 'entero');
update cycles set closed_at = '2026-12-06' where id = :'cy2';
-- 120,00 de diésel prorrateado al CIF 903 de la camaronera 52 (cuenta de gasto propia, no la de costo de ventas).
reset role;
update product_accounts set debit_account = '5.2.01.02.004', debit_name = 'COMBUSTIBLES' where company_id = :'company_a' and product_code = 'GASO';
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', '2026-12-10',
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'GASO', 'item_name', 'Diésel 52', 'unit', 'kg', 'unit_name', 'GALON', 'qty', 12, 'unit_cost', 10, 'kind', 'insumo'))))->>'id') as d1 \gset
select confirm_feed_issue(:'d1', '{"GASO": 500}') is not null as ok;
select issue_line_id as l1 from prorrateo_pendientes where issue_id = :'d1' \gset
select prorratear(:'company_a', jsonb_build_object('date', '2026-12-10', 'destino', 'cif', 'center_ids', jsonb_build_array(:'c903'), 'line_ids', jsonb_build_array(:'l1'))) is not null as ok;

-- Vista previa y liquidación por hectáreas-día del mes: P01 5 ha × 14 días = 70, P02 5 ha × 6 días = 30.
select liquidacion_cif_vista(:'company_a', jsonb_build_object('date', '2026-12-14', 'farm_id', :'f52')) as vista \gset
select liquidar_cif(:'company_a', jsonb_build_object('date', '2026-12-14', 'farm_id', :'f52', 'note', 'CIF diciembre')) as lid \gset
reset role;
select set_config('t.vista', :'vista', false) is not null as a, set_config('t.lid', :'lid', false) is not null as b,
       set_config('t.cy1', :'cy1', false) is not null as c, set_config('t.cy2', :'cy2', false) is not null as d,
       set_config('t.c903', :'c903', false) is not null as e, set_config('t.k903', :'k903', false) is not null as f;
do $$
declare v jsonb := current_setting('t.vista')::jsonb; lid uuid := current_setting('t.lid')::uuid;
        cy1 uuid := current_setting('t.cy1')::uuid; cy2 uuid := current_setting('t.cy2')::uuid; e record; lns text;
begin
  if (v->>'total')::numeric <> 120 then raise exception 'FALLO: vista total (%)', v; end if;
  if jsonb_array_length(v->'corridas') <> 2 then raise exception 'FALLO: vista corridas (%)', v; end if;
  if (select sum(amount) from cost_movements where cost_center_id = current_setting('t.c903')::uuid) <> 0 then raise exception 'FALLO: el CIF no quedó en cero'; end if;
  if (select sum(m.amount) from cost_movements m where m.source_type = 'liquidacion_cif' and m.source_id = lid and m.cost_center_id = cost_stage(cy1, '30')) <> 84 then
    raise exception 'FALLO: P01 recibe 84 (%)', (select sum(m.amount) from cost_movements m where m.source_type = 'liquidacion_cif' and m.source_id = lid and m.cost_center_id = cost_stage(cy1, '30')); end if;
  if (select sum(m.amount) from cost_movements m where m.source_type = 'liquidacion_cif' and m.source_id = lid and m.cost_center_id = cost_stage(cy2, '30')) <> 36 then
    raise exception 'FALLO: P02 recibe 36'; end if;
  -- P02 cerrada: va al ajuste de cierre. P01 abierta con final sin ERP: la final se revalora.
  if (select amount from corrida_ajustes where cycle_id = cy2 and kind = 'cierre' and status = 'activo') <> 36 then raise exception 'FALLO: cierre de P02'; end if;
  if (select sum(saldo) from corrida_saldos(cy1, null, null, null)) <> 0 or (select sum(saldo) from corrida_saldos(cy2, null, null, null)) <> 0 then
    raise exception 'FALLO: saldos de las corridas'; end if;
  if (select cost from harvests where cycle_id = cy1 and voided_at is null) <> 354.10 + 84 then raise exception 'FALLO: final de P01 revalorada'; end if;
  -- Diario: debe animales vivos con el .30 de cada corrida; haber la cuenta del diésel con el centro 903.
  select * into e from accounting_entries where source = 'liquidacion_cif' and source_id = lid;
  if e.status <> 'listo' or e.total_debit <> 120 or e.total_credit <> 120 or e.doc not like 'LCI-%' then raise exception 'FALLO: diario LCI (% % %)', e.status, e.total_debit, e.missing; end if;
  select string_agg(account_code || ' ' || debit || '/' || credit, ', ' order by line_no) into lns from accounting_entry_lines where entry_id = e.id;
  if lns <> '1.2.03.01.001 84.00/0.00, 1.2.03.01.001 36.00/0.00, 5.2.01.02.004 0.00/120.00' then raise exception 'FALLO: líneas LCI (%)', lns; end if;
  if (select sum(debit - credit) from accounting_entry_lines l join accounting_entries x on x.id = l.entry_id
       where x.status <> 'anulado' and l.cost_center_code = current_setting('t.k903')) <> 0 then raise exception 'FALLO: 903 en diarios no queda en cero'; end if;
end $$;
-- El cuadre de ambas corridas queda sin diferencia entre libro y diarios.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select string_agg(saldo || '/' || diario_saldo, ',') as cq from cuadre_corridas(array[:'cy1'::uuid, :'cy2'::uuid]) \gset
-- Anular: el CIF vuelve al 903 y el cierre de P02 se quita.
select anular_liquidacion_cif(:'lid', 'prueba');
reset role;
select set_config('t.cq', :'cq', false) is not null as ok;
do $$ begin
  if current_setting('t.cq') <> '0.00/0.00,0.00/0.00' then raise exception 'FALLO: cuadre tras liquidar (%)', current_setting('t.cq'); end if;
  if (select sum(amount) from cost_movements where cost_center_id = current_setting('t.c903')::uuid) <> 120 then raise exception 'FALLO: anular no devolvió el CIF'; end if;
  if exists (select 1 from corrida_ajustes where cycle_id = current_setting('t.cy2')::uuid and kind = 'cierre' and status = 'activo' and amount <> 0) then raise exception 'FALLO: cierre tras anular'; end if;
  if (select status from accounting_entries where source = 'liquidacion_cif' and source_id = current_setting('t.lid')::uuid) <> 'anulado' then raise exception 'FALLO: diario anulado'; end if;
end $$;
-- Otra empresa no liquida.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
\set ON_ERROR_STOP off
select liquidar_cif(:'company_a', jsonb_build_object('date', '2026-12-14', 'farm_id', :'f52'));
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if (select count(*) from liquidaciones_cif) <> 1 then raise exception 'FALLO: otra empresa liquidó'; end if;
end $$;
select 'liquidacion_cif_test OK' as resultado;
