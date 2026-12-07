\set ON_ERROR_STOP on
-- Descargo de alimento (0018): borrador, confirmación con stock del ERP, kardex, tope, anulación y auditoría.
-- Corre después de costos_test.sql.

reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
select c.id as cycle_a from cycles c where c.company_id = :'company_a' and c.closed_at is null order by c.created_at limit 1 \gset

set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
insert into warehouses(company_id, erp_code, name) values (:'company_a', '1', 'Bodega central') returning id as wh \gset
insert into inventory_settings(company_id, erp_company, erp_branch, confirm_limit_usd) values (:'company_a', '1', '1', 500);

-- Campo crea el borrador: dos líneas del mismo producto (20 + 10 sacos de 25 kg a 30 USD).
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000c', false);
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', current_date, 'reference', 'OT-7',
  'lines', jsonb_build_array(
    jsonb_build_object('item_code', 'BAL35', 'item_name', 'Balanceado 35%', 'unit', 'saco', 'unit_name', 'SACO 25 KG', 'kg_per_unit', 25, 'cycle_id', :'cycle_a', 'qty', 20, 'kg', 500, 'unit_cost', 30),
    jsonb_build_object('item_code', 'BAL35', 'item_name', 'Balanceado 35%', 'unit', 'saco', 'kg_per_unit', 25, 'cycle_id', :'cycle_a', 'qty', 10, 'kg', 250, 'unit_cost', 30)
  )))->>'id') as issue \gset

-- Supera el tope de 500 USD (900): campo no confirma.
\set ON_ERROR_STOP off
select confirm_feed_issue(:'issue', '{"BAL35": 100}');
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if (select status from feed_issues) <> 'borrador' then raise exception 'FALLO: campo confirmó sobre el tope'; end if;
  if (select total from feed_issues) <> 900 then raise exception 'FALLO: total del borrador'; end if;
end $$;

-- La administración tampoco confirma sin stock suficiente (ERP 25 < 30).
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
\set ON_ERROR_STOP off
select confirm_feed_issue(:'issue', '{"BAL35": 25}');
\set ON_ERROR_STOP on
select confirm_feed_issue(:'issue', '{"BAL35": 40}');
reset role;
do $$ begin
  if (select status from feed_issues) <> 'confirmado' then raise exception 'FALLO: no se confirmó'; end if;
  if (select count(*) from feedings where issue_line_id is not null and voided_at is null) <> 2 then raise exception 'FALLO: registros de alimento'; end if;
  if (select sum(kg) from feedings where issue_line_id is not null) <> 750 then raise exception 'FALLO: kg al alimento'; end if;
  if (select string_agg(distinct warehouse_doc, ',') from feedings where issue_line_id is not null) <> 'DA-000001' then raise exception 'FALLO: documento en el alimento'; end if;
  if (select sum(qty) from stock_movements) <> -30 then raise exception 'FALLO: kardex'; end if;
  if (select unit_cost from feed_items where erp_code = 'BAL35') <> 30 then raise exception 'FALLO: costo recordado'; end if;
  if (select string_agg(coalesce(unit_name, '-'), ',' order by line_no) from feed_issue_lines where issue_id = (select id from feed_issues where doc_number = 1)) <> 'SACO 25 KG,-' then
    raise exception 'FALLO: unidad del ERP en la línea'; end if;
  if not exists (select 1 from cost_movements where source_type = 'feeding' and amount = 600) then raise exception 'FALLO: costo en Engorde'; end if;
end $$;

-- Los productos son del ERP: nadie los edita desde la app (0019).
set role authenticated;
\set ON_ERROR_STOP off
update feed_items set kg_per_unit = 1;
insert into feed_items(company_id, erp_code) values (:'company_a', 'NUEVO');
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if exists (select 1 from feed_items where kg_per_unit = 1 or erp_code = 'NUEVO') then raise exception 'FALLO: se editó un producto desde la app'; end if;
end $$;

-- Segundo descargo: el disponible es el stock del ERP tal cual (10 < 15 no alcanza).
set role authenticated;
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', current_date,
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'BAL35', 'item_name', 'Balanceado 35%', 'cycle_id', :'cycle_a', 'phase_code', '10', 'qty', 15, 'kg', 375, 'unit_cost', 30))))->>'id') as issue2 \gset
\set ON_ERROR_STOP off
select confirm_feed_issue(:'issue2', '{"BAL35": 10}');
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if (select status from feed_issues where doc_number = 2) <> 'borrador' then raise exception 'FALLO: confirmó sin stock en el ERP'; end if;
end $$;

-- El alimento del descargo no se edita suelto.
set role authenticated;
\set ON_ERROR_STOP off
update feedings set kg = 1 where issue_line_id is not null;
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if exists (select 1 from feedings where issue_line_id is not null and kg = 1) then raise exception 'FALLO: se editó el alimento del descargo'; end if;
end $$;

-- Campo no anula un confirmado; la administración sí, con motivo.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000c', false);
\set ON_ERROR_STOP off
select void_feed_issue(:'issue', 'error');
\set ON_ERROR_STOP on
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select void_feed_issue(:'issue', 'Piscina equivocada');
-- Con ERP 40 el segundo ya cabe.
select confirm_feed_issue(:'issue2', '{"BAL35": 40}');
select post_feed_issue(:'issue2', 'EGR-123');
reset role;
do $$ begin
  if (select status from feed_issues where doc_number = 1) <> 'anulado' then raise exception 'FALLO: no se anuló'; end if;
  if (select count(*) from feedings f join feed_issue_lines l on l.id = f.issue_line_id where l.issue_id = (select id from feed_issues where doc_number = 1) and f.voided_at is null) <> 0 then
    raise exception 'FALLO: quedó alimento vivo del anulado'; end if;
  if (select sum(qty) from stock_movements) <> -15 then raise exception 'FALLO: kardex tras anular'; end if;
  if (select status from feed_issues where doc_number = 2) <> 'contabilizado' then raise exception 'FALLO: contabilizar'; end if;
  if not exists (select 1 from cost_movements m join cost_centers c on c.id = m.cost_center_id join feedings f on f.id = m.source_id join feed_issue_lines l on l.id = f.issue_line_id
                  where m.source_type = 'feeding' and l.issue_id = (select id from feed_issues where doc_number = 2) and c.kind = 'etapa' and c.code = '30' and m.amount = 450) then
    raise exception 'FALLO: el alimento va solo a 30 Engorde aunque se elija 10 (0033)'; end if;
  if (select string_agg(action, ',' order by id) from record_history where table_name = 'feed_issues') <> 'crear,confirmar,crear,anular,confirmar,contabilizar' then
    raise exception 'FALLO: historial (%)', (select string_agg(action, ',' order by id) from record_history where table_name = 'feed_issues'); end if;
end $$;

\echo 'OK: descargo de alimento'
