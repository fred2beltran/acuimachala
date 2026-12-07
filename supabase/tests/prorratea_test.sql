\set ON_ERROR_STOP on
-- 0036: casilla Prorratea en cuentas contables; el descargo acepta esos productos sin piscina.

reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
select id as wh from warehouses where company_id = :'company_a' limit 1 \gset
insert into product_accounts(company_id, product_code, movement, debit_account, debit_name, credit_account, credit_name, prorratea)
values (:'company_a', 'GASO', 'todos', '5.1.01.01.001', 'COMBUSTIBLES', '1.1.03.01.002', 'INV. SUMINISTROS', true),
       (:'company_a', 'CLORO', 'todos', '1.2.03.01.001', 'ANIMALES VIVOS', '1.1.03.01.001', 'INV. MPD', false)
on conflict (company_id, product_code, movement) do update set prorratea = excluded.prorratea;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);

-- Producto sin Prorratea y sin piscina: no se graba.
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', current_date,
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'CLORO', 'item_name', 'Cloro', 'unit', 'kg', 'unit_name', 'KG', 'qty', 3, 'unit_cost', 2, 'kind', 'insumo'))))->>'id') as d1 \gset
\set ON_ERROR_STOP off
select confirm_feed_issue(:'d1', '{"CLORO": 100}');
\set ON_ERROR_STOP on
reset role;
select set_config('t.d1', :'d1', false) is not null as ok;
do $$ begin
  if (select status from feed_issues where id = current_setting('t.d1')::uuid) <> 'borrador' then raise exception 'FALLO: grabó sin piscina un producto que no se prorratea'; end if;
end $$;

-- Producto con Prorratea: se graba sin piscina, descuenta stock, sin costo en corridas, diario sin centro.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', current_date,
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'GASO', 'item_name', 'Gasolina', 'unit', 'kg', 'unit_name', 'GALON', 'qty', 10, 'unit_cost', 4.5, 'kind', 'alimento'))))->>'id') as d2 \gset
select confirm_feed_issue(:'d2', '{"GASO": 50}') is not null as ok;
reset role;
select set_config('t.d2', :'d2', false) is not null as ok;
do $$
declare eid uuid;
begin
  if (select status from feed_issues where id = current_setting('t.d2')::uuid) <> 'confirmado' then raise exception 'FALLO: no grabó el producto que se prorratea'; end if;
  if exists (select 1 from feedings f join feed_issue_lines l on l.id = f.issue_line_id where l.issue_id = current_setting('t.d2')::uuid) then raise exception 'FALLO: creó alimento sin piscina'; end if;
  if (select count(*) from stock_movements where issue_id = current_setting('t.d2')::uuid and qty = -10) <> 1 then raise exception 'FALLO: kardex'; end if;
  select id into eid from accounting_entries where source = 'descargo' and source_id = current_setting('t.d2')::uuid;
  if eid is null then raise exception 'FALLO: sin diario'; end if;
  if (select status from accounting_entries where id = eid) <> 'listo' then raise exception 'FALLO: diario no listo (%)', (select missing from accounting_entries where id = eid); end if;
  if not exists (select 1 from accounting_entry_lines where entry_id = eid and account_code = '5.1.01.01.001' and debit = 45 and cost_center_code is null) then raise exception 'FALLO: debe sin centro'; end if;
  if not exists (select 1 from accounting_entry_lines where entry_id = eid and account_code = '1.1.03.01.002' and credit = 45) then raise exception 'FALLO: haber'; end if;
end $$;
set role authenticated;
select void_feed_issue(:'d2', 'prueba prorratea');
reset role;
do $$ begin
  if (select count(*) from stock_movements where issue_id = current_setting('t.d2')::uuid) <> 2 then raise exception 'FALLO: reverso del kardex'; end if;
  if (select status from accounting_entries where source = 'descargo' and source_id = current_setting('t.d2')::uuid) <> 'anulado' then raise exception 'FALLO: diario anulado'; end if;
end $$;

-- Excel: prorratea vacío conserva el valor; si/no lo cambia.
set role authenticated;
select import_product_accounts(:'company_a', jsonb_build_array(
  jsonb_build_object('product_code', 'GASO', 'debit_account', '5.1.01.01.001', 'credit_account', '1.1.03.01.002'),
  jsonb_build_object('product_code', 'CLORO', 'debit_account', '1.2.03.01.001', 'credit_account', '1.1.03.01.001', 'prorratea', true),
  jsonb_build_object('product_code', 'NUEVO', 'debit_account', '1.2.03.01.001', 'credit_account', '1.1.03.01.001')), false) is not null as ok;
reset role;
do $$ begin
  if not (select prorratea from product_accounts where product_code = 'GASO') then raise exception 'FALLO: vacío borró prorratea'; end if;
  if not (select prorratea from product_accounts where product_code = 'CLORO') then raise exception 'FALLO: Excel no marcó prorratea'; end if;
  if (select prorratea from product_accounts where product_code = 'NUEVO') then raise exception 'FALLO: nuevo debe quedar sin prorratea'; end if;
end $$;
\echo 'prorratea_test OK'
