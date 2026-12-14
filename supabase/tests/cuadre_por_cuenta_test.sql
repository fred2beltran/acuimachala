\set ON_ERROR_STOP on
-- 0052: costo total de la corrida desde el libro = «Costo cargado» del cuadre (0051).
reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
create temp table cl as select null::uuid as cycle_id, null::numeric as libro, null::numeric as cargado limit 0;
grant all on cl to authenticated;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
insert into cl
select q.cycle_id, l.total, q.cargado
  from cuadre_corridas(array(select id from cycles where company_id = :'company_a')) q
  full join cycles_ledger_cost(array(select id from cycles where company_id = :'company_a')) l on l.cycle_id = q.cycle_id;
select count(*) as otra from cycles_ledger_cost(array(select id from cycles where company_id = :'company_a')) \gset
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
select count(*) as otra_b from cycles_ledger_cost(array(select id from cycles where company_id = :'company_a')) \gset
reset role;
select set_config('t.n', :'otra', false) is not null as ok, set_config('t.nb', :'otra_b', false) is not null as ok2;
do $$ begin
  if current_setting('t.n')::int = 0 then raise exception 'FALLO: sin filas'; end if;
  if current_setting('t.nb')::int <> 0 then raise exception 'FALLO: otra empresa ve costos'; end if;
  if exists (select 1 from cl where libro is distinct from cargado) then raise exception 'FALLO: libro distinto del cargado del cuadre'; end if;
  if not exists (select 1 from cl c join cost_movements m on true join cost_centers k on k.cycle_id = c.cycle_id join cost_centers x on x.id = m.cost_center_id
                  where m.source_type = 'insumo' and (x.id = k.id or x.path like k.path || '.%')) then
    raise exception 'FALLO: la prueba necesita insumos de bodega en alguna corrida'; end if;
end $$;
drop table cl;

-- Caso de Freddy (2026-12-14): el insumo va a una cuenta de gasto (5.1.01.04.022) y el balanceado a 1.2.03.01.001.
-- La cosecha final acredita cada etapa en esas mismas cuentas: el libro y los diarios quedan en cero.
reset role;
select id as wh from warehouses where company_id = :'company_a' limit 1 \gset
insert into product_accounts(company_id, product_code, movement, debit_account, debit_name, credit_account, credit_name) values
  (:'company_a', 'CAL52', 'todos', '5.1.01.04.022', 'INSUMOS CAMARONERA', '1.1.03.01.001', 'INV. MATERIALES'),
  (:'company_a', 'BAL52', 'todos', '1.2.03.01.001', 'ANIMALES VIVOS EN CRECIMIENTO', '1.1.03.01.001', 'INV. MATERIALES')
on conflict do nothing;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
insert into farms(company_id, code, name) values (:'company_a', '52', 'Camaronera 52') returning id as f52 \gset
insert into ponds(company_id, farm_id, name, hectares) values (:'company_a', :'f52', 'P01', 5) returning id as p52 \gset
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'p52', '2026-10-01') returning id as cy52 \gset
update cycles set stocking_date = '2026-10-05', larvae_stocked = 500000 where id = :'cy52';
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', '2026-11-01',
  'lines', jsonb_build_array(
    jsonb_build_object('item_code', 'CAL52', 'item_name', 'Cal', 'unit', 'kg', 'unit_name', 'KG', 'kind', 'insumo', 'cycle_id', :'cy52', 'phase_code', '30', 'qty', 10, 'unit_cost', 5.41),
    jsonb_build_object('item_code', 'BAL52', 'item_name', 'Balanceado', 'unit', 'saco', 'kind', 'alimento', 'cycle_id', :'cy52', 'qty', 10, 'kg', 250, 'unit_cost', 30)))))->>'id' as d52 \gset
select confirm_feed_issue(:'d52', '{"CAL52": 1000, "BAL52": 1000}') is not null as ok;
insert into harvests(company_id, cycle_id, date, pounds, avg_weight_g, harvest_type, presentation)
  values (:'company_a', :'cy52', '2026-12-10', 1500, 18, 'final', 'entero') returning id as h52 \gset
reset role;
select set_config('t.cy52', :'cy52', false) is not null as ok, set_config('t.h52', :'h52', false) is not null as ok2;
do $$ declare cy uuid := current_setting('t.cy52')::uuid; h uuid := current_setting('t.h52')::uuid; r record; lns text; begin
  if (select cost from harvests where id = h) <> 354.10 then raise exception 'FALLO: costo de la final %', (select cost from harvests where id = h); end if;
  select string_agg(account_code || ' ' || debit || '/' || credit, ', ' order by line_no) into lns
    from accounting_entry_lines l join accounting_entries e on e.id = l.entry_id where e.source = 'cosecha' and e.source_id = h;
  if lns <> '1.1.07.01.001 354.10/0.00, 1.2.03.01.001 0.00/300.00, 5.1.01.04.022 0.00/54.10' then raise exception 'FALLO: diario por cuenta (%)', lns; end if;
  -- Cada cuenta queda en cero en los centros de la corrida.
  if exists (select 1 from accounting_entry_lines l join accounting_entries e on e.id = l.entry_id
              where e.status <> 'anulado' and l.account_code in ('1.2.03.01.001', '5.1.01.04.022')
                and l.cost_center_code in (select coalesce(c.erp_code, c.path) from cost_centers c join cost_centers k on k.cycle_id = cy where c.id = k.id or c.path like k.path || '.%')
              group by l.account_code having sum(l.debit - l.credit) <> 0) then raise exception 'FALLO: cuentas sin vaciar'; end if;
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select saldo as s52, diario_saldo as d52s from cuadre_corridas(array[:'cy52'::uuid]) \gset
reset role;
select set_config('t.s52', :'s52', false) is not null as ok, set_config('t.d52s', :'d52s', false) is not null as ok2;
do $$ begin
  if current_setting('t.s52')::numeric <> 0 or current_setting('t.d52s')::numeric <> 0 then
    raise exception 'FALLO: cuadre libro % diarios %', current_setting('t.s52'), current_setting('t.d52s'); end if;
end $$;

-- Una cosecha histórica anulada deja su diario de 0030 anulado.
select h.id as hl from harvests h join accounting_entries e on e.source = 'cosecha' and e.source_id = h.id
 where h.legacy and h.voided_at is null and e.status <> 'anulado' and e.exported_at is null limit 1 \gset
update harvests set voided_at = now(), void_reason = 'prueba 0052' where id = :'hl';
select set_config('t.hl', :'hl', false) is not null as ok;
do $$ begin
  if (select status from accounting_entries where source = 'cosecha' and source_id = current_setting('t.hl')::uuid) <> 'anulado' then
    raise exception 'FALLO: diario de la histórica anulada sigue vigente'; end if;
end $$;
-- Corridas + fuera de corridas = todo el libro de la empresa.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select coalesce(sum(saldo), 0) as fuera from cuadre_fuera_corridas(:'company_a') \gset
select coalesce(sum(q.cargado), 0) as corr from cuadre_corridas(array(select y.id from cycles y join ponds p on p.id = y.pond_id where y.company_id = :'company_a' and p.kind <> 'precriadero')) q \gset
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
select count(*) as fuera_b from cuadre_fuera_corridas(:'company_a') \gset
reset role;
select set_config('t.fuera', :'fuera', false) is not null as ok, set_config('t.corr', :'corr', false) is not null as ok2, set_config('t.fb', :'fuera_b', false) is not null as ok3,
       set_config('t.ca', :'company_a', false) is not null as ok4;
do $$ begin
  if current_setting('t.fb')::int <> 0 then raise exception 'FALLO: otra empresa ve lo de fuera'; end if;
  if current_setting('t.fuera')::numeric + current_setting('t.corr')::numeric
     <> (select round(sum(amount), 2) from cost_movements where company_id = current_setting('t.ca')::uuid) then
    raise exception 'FALLO: corridas % + fuera % <> libro %', current_setting('t.corr'), current_setting('t.fuera'),
      (select round(sum(amount), 2) from cost_movements where company_id = current_setting('t.ca')::uuid); end if;
end $$;
select 'cuadre_por_cuenta_test OK' as resultado;
