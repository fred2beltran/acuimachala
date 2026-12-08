\set ON_ERROR_STOP on
-- 0039: sin prorrateo por reglas; el prorrateo de descargos sigue igual.

reset role;
do $$ begin
  if to_regclass('public.allocation_rules') is not null or to_regclass('public.allocation_runs') is not null then raise exception 'FALLO: siguen las tablas'; end if;
  if exists (select 1 from pg_proc where proname in ('run_allocation', 'reverse_allocation', 'bio_transfer_settle_company')) then raise exception 'FALLO: siguen las funciones'; end if;
  if exists (select 1 from cost_movements where source_type = 'allocation') then raise exception 'FALLO: siguen movimientos'; end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.prosrc ~ 'allocation_r(ules|uns)|run_allocation') then
    raise exception 'FALLO: función que aún usa el prorrateo por reglas: %', (select string_agg(p.proname, ', ') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.prosrc ~ 'allocation_r(ules|uns)|run_allocation');
  end if;
end $$;

select id as company_a from companies where name = 'Camaronera A' \gset
select id as wh from warehouses where company_id = :'company_a' limit 1 \gset
-- Una camaronera nueva crea sus indirectos sin reglas.
insert into farms(company_id, code, name) values (:'company_a', '47', 'Camaronera 47') returning id as f47 \gset
select set_config('t.f47', :'f47', false) is not null as ok;
do $$ begin
  if (select count(*) from cost_centers c join cost_centers f on f.farm_id = current_setting('t.f47')::uuid and c.path like f.path || '.90%.0001.01') <> 5 then
    raise exception 'FALLO: indirectos de la camaronera nueva'; end if;
end $$;

-- El prorrateo de descargos sigue funcionando y es el costo indirecto de la corrida.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', current_date,
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'GASO', 'item_name', 'Diésel', 'unit', 'kg', 'unit_name', 'GALON', 'qty', 3, 'unit_cost', 10, 'kind', 'insumo'))))->>'id') as d1 \gset
select confirm_feed_issue(:'d1', '{"GASO": 50}') is not null as ok;
select issue_line_id as l1 from prorrateo_pendientes where issue_id = :'d1' \gset
select prorratear(:'company_a', jsonb_build_object('date', current_date, 'basis', 'iguales', 'line_ids', jsonb_build_array(:'l1'))) as pid \gset
select l.cycle_id as cy, (select sum(amount) from prorrateo_lineas x where x.prorrateo_id = :'pid' and x.cycle_id = l.cycle_id) as amt
  from prorrateo_lineas l where l.prorrateo_id = :'pid' limit 1 \gset
select set_config('t.cy', :'cy', false) is not null as ok;
select set_config('t.amt', :'amt', false) is not null as ok;
do $$ begin
  if cycle_indirect_cost(current_setting('t.cy')::uuid) < current_setting('t.amt')::numeric then raise exception 'FALLO: costo indirecto sin el prorrateo de descargos'; end if;
  if (select total from cycles_indirect_cost(array[current_setting('t.cy')::uuid])) <> cycle_indirect_cost(current_setting('t.cy')::uuid) then raise exception 'FALLO: costo indirecto por lote'; end if;
end $$;
reset role;
\echo 'quitar_prorrateo_test OK'
