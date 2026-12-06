\set ON_ERROR_STOP on
-- Coherencia operativa y contable (0028-0030): sin registros manuales, descargo de insumos sin señal
-- y diario de la cosecha. Corre después de descargo_test.sql.

reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
select c.id as cycle_a from cycles c where c.company_id = :'company_a' and c.closed_at is null order by c.created_at limit 1 \gset
select id as wh from warehouses where company_id = :'company_a' limit 1 \gset
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);

-- 0028: nada a mano.
\set ON_ERROR_STOP off
insert into feedings(company_id, cycle_id, date, kg, cost) values (:'company_a', :'cycle_a', current_date, 10, 5);
insert into expenses(company_id, cycle_id, date, category, amount) values (:'company_a', :'cycle_a', current_date, 'otros', 7);
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if exists (select 1 from feedings where issue_line_id is null and kg = 10 and cost = 5) then raise exception 'FALLO: alimento manual'; end if;
  if exists (select 1 from expenses where amount = 7 and category = 'otros' and created_at > now() - interval '1 minute') then raise exception 'FALLO: costo manual'; end if;
end $$;

-- 0029: un descargo con alimento e insumo, hecho "sin señal" (client_id), enviado dos veces.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select gen_random_uuid() as ckey \gset
select set_config('t.ckey', :'ckey', false) is not null as ok;
select save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', current_date, 'client_id', :'ckey',
  'lines', jsonb_build_array(
    jsonb_build_object('item_code', 'BAL35', 'item_name', 'Balanceado 35%', 'unit', 'saco', 'cycle_id', :'cycle_a', 'qty', 2, 'kg', 50, 'unit_cost', 30, 'kind', 'alimento'),
    jsonb_build_object('item_code', 'CAL', 'item_name', 'Cal agrícola', 'unit', 'saco', 'unit_name', 'SACO', 'cycle_id', :'cycle_a', 'qty', 4, 'unit_cost', 5, 'kind', 'insumo')
  ))) is not null as ok;
-- Reenvío: mismo id, no crea otro.
select save_feed_issue(jsonb_build_object('id', null, 'company_id', :'company_a', 'warehouse_id', :'wh', 'date', current_date, 'client_id', :'ckey',
  'lines', jsonb_build_array(
    jsonb_build_object('item_code', 'BAL35', 'item_name', 'Balanceado 35%', 'unit', 'saco', 'cycle_id', :'cycle_a', 'qty', 2, 'kg', 50, 'unit_cost', 30, 'kind', 'alimento'),
    jsonb_build_object('item_code', 'CAL', 'item_name', 'Cal agrícola', 'unit', 'saco', 'unit_name', 'SACO', 'cycle_id', :'cycle_a', 'qty', 4, 'unit_cost', 5, 'kind', 'insumo')
  ))) is not null as ok;
-- Al llegar, el saldo del ERP no alcanza para la cal: queda en borrador.
\set ON_ERROR_STOP off
select confirm_feed_issue(:'ckey', '{"BAL35": 100, "CAL": 3}');
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if (select count(*) from feed_issues where id = current_setting('t.ckey')::uuid) <> 1 then raise exception 'FALLO: client_id'; end if;
  if (select count(*) from feed_issue_lines where issue_id = current_setting('t.ckey')::uuid) <> 2 then raise exception 'FALLO: líneas duplicadas'; end if;
  if (select status from feed_issues where id = current_setting('t.ckey')::uuid) <> 'borrador' then raise exception 'FALLO: grabó sin saldo'; end if;
end $$;
set role authenticated;
select confirm_feed_issue(:'ckey', '{"BAL35": 100, "CAL": 10}');
reset role;
do $$ begin
  if (select status from feed_issues where id = current_setting('t.ckey')::uuid) <> 'confirmado' then raise exception 'FALLO: no grabó con saldo'; end if;
  if (select count(*) from feedings f join feed_issue_lines l on l.id = f.issue_line_id where l.issue_id = current_setting('t.ckey')::uuid) <> 1 then raise exception 'FALLO: el insumo creó alimento'; end if;
  if (select kg from feed_issue_lines where issue_id = current_setting('t.ckey')::uuid and kind = 'insumo') is not null then raise exception 'FALLO: kg en insumo'; end if;
  if not exists (select 1 from cost_movements m join cost_elements e on e.id = m.cost_element_id
                  where m.source_type = 'insumo' and m.amount = 20 and e.code = 'INSUM') then raise exception 'FALLO: costo del insumo'; end if;
  if (select count(*) from stock_movements where issue_id = current_setting('t.ckey')::uuid) <> 2 then raise exception 'FALLO: kardex del insumo'; end if;
  if (select count(*) from accounting_entries where source = 'descargo' and source_id = current_setting('t.ckey')::uuid) <> 1 then raise exception 'FALLO: diario del descargo'; end if;
end $$;
set role authenticated;
select void_feed_issue(:'ckey', 'prueba');
reset role;
do $$ begin
  if exists (select 1 from cost_movements where source_type = 'insumo') then raise exception 'FALLO: el insumo anulado sigue en costos'; end if;
end $$;

-- 0030: diario de la cosecha. Cuentas del camarón (movimiento cosecha).
insert into product_accounts(company_id, product_code, movement, debit_account, debit_name, credit_account, credit_name)
values (:'company_a', 'CAM01', 'cosecha', '1.1.03.02.001', 'INV. CAMARON COSECHADO', '1.2.03.01.001', 'ANIMALES VIVOS EN CRECIMIENTO');
select round(cycle_accumulated_cost(:'cycle_a'), 2) as acum \gset
select set_config('t.acum', :'acum', false) is not null as ok;
insert into harvests(company_id, cycle_id, date, pounds, price_per_lb, harvest_type) values (:'company_a', :'cycle_a', current_date, 1000, 2, 'raleo') returning id as h1 \gset
select set_config('t.h1', :'h1', false) is not null as ok;
do $$ begin
  if (select status from accounting_entries where source = 'cosecha') <> 'incompleto' then raise exception 'FALLO: raleo sin valorar debe quedar incompleto'; end if;
  if (select missing from accounting_entries where source = 'cosecha') not like 'Elige el producto%' then raise exception 'FALLO: motivo sin producto (%)', (select missing from accounting_entries where source = 'cosecha'); end if;
end $$;
update inventory_settings set harvest_item_code = 'CAM01' where company_id = :'company_a';
insert into harvests(company_id, cycle_id, date, pounds, price_per_lb, harvest_type) values (:'company_a', :'cycle_a', current_date, 3000, 2, 'final') returning id as h2 \gset
select set_config('t.h2', :'h2', false) is not null as ok;
do $$ declare acum numeric := current_setting('t.acum')::numeric; begin
  if acum <= 0 then raise exception 'FALLO: la corrida de prueba no tiene costo'; end if;
  if (select count(*) from accounting_entries where source = 'cosecha' and status = 'listo') <> 2 then raise exception 'FALLO: diarios de cosecha listos'; end if;
  if (select sum(total_debit) from accounting_entries where source = 'cosecha') <> acum then raise exception 'FALLO: costo acumulado repartido'; end if;
  if (select total_debit from accounting_entries where source_id = current_setting('t.h1')::uuid) <> round(acum * 0.25, 2) then raise exception 'FALLO: reparto por libras'; end if;
  if exists (select 1 from accounting_entries where source = 'cosecha' and total_debit <> total_credit) then raise exception 'FALLO: diario descuadrado'; end if;
  if (select string_agg(account_code || ':' || (debit > 0)::text, ',' order by line_no) from accounting_entry_lines l join accounting_entries e on e.id = l.entry_id where e.source_id = current_setting('t.h2')::uuid)
     <> '1.1.03.02.001:true,1.2.03.01.001:false' then raise exception 'FALLO: cuentas del diario de cosecha'; end if;
end $$;
-- Anular el raleo: su diario se anula y el costo entero va a la final.
update harvests set voided_at = now(), void_reason = 'prueba' where id = :'h1';
do $$ declare acum numeric := current_setting('t.acum')::numeric; begin
  if (select status from accounting_entries where source_id = current_setting('t.h1')::uuid) <> 'anulado' then raise exception 'FALLO: diario de cosecha anulada'; end if;
  if (select total_debit from accounting_entries where source_id = current_setting('t.h2')::uuid) <> acum then raise exception 'FALLO: reparto tras anular'; end if;
end $$;
do $$ begin
  if not exists (select 1 from schema_migrations where version = '0030') then raise exception 'FALLO: 0030 no registrada'; end if;
end $$;

\echo 'OK: coherencia operativa y contable'
