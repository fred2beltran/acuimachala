\set ON_ERROR_STOP on
-- 0047: prorrateo a centros CIF con base (medida en la camaronera de cada centro).

reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
select id as wh from warehouses where company_id = :'company_a' limit 1 \gset
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', current_date,
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'GASO', 'item_name', 'Diésel CIF base', 'unit', 'kg', 'unit_name', 'GALON', 'qty', 10, 'unit_cost', 10, 'kind', 'insumo'))))->>'id') as d1 \gset
select confirm_feed_issue(:'d1', '{"GASO": 50}') is not null as ok;
select issue_line_id as l1 from prorrateo_pendientes where issue_id = :'d1' \gset
select set_config('t.l1', :'l1', false) is not null as ok;

-- Vista por hectáreas: cada centro pesa lo que suman las corridas abiertas de su camaronera.
select prorrateo_vista(:'company_a', jsonb_build_object('destino', 'cif', 'basis', 'hectareas', 'line_ids', jsonb_build_array(:'l1'))) as vista \gset
select set_config('t.vista', :'vista', false) is not null as ok;
reset role;
do $$ declare v jsonb := current_setting('t.vista')::jsonb; x jsonb; fid uuid; esperado numeric; distintos int; begin
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', true);
  for x in select * from jsonb_array_elements(v->'destinos') loop
    select f.farm_id into fid from cost_centers c join cost_centers f on f.company_id = c.company_id and f.farm_id is not null
       and f.path = split_part(c.path, '.', 1) || '.' || split_part(c.path, '.', 2) where c.id = (x->>'id')::uuid;
    select coalesce(sum(y.hectares), 0) into esperado from cycles cy join ponds y on y.id = cy.pond_id
     where cy.closed_at is null and y.farm_id = fid and coalesce(cy.start_date, cy.stocking_date) <= current_date;
    if (x->>'weight')::numeric <> esperado then raise exception 'FALLO: peso % de % (esperado %)', x->>'weight', x->>'path', esperado; end if;
  end loop;
  select count(distinct e->>'weight') into distintos from jsonb_array_elements(v->'destinos') e;
  raise notice 'pesos distintos por hectáreas: %', distintos;
end $$;

-- Dos centros de camaroneras distintas con base > 0: el reparto sigue la base.
select (x->>'id') as ca, (x->>'weight')::numeric as wa from jsonb_array_elements((:'vista'::jsonb)->'destinos') x
 where (x->>'weight')::numeric > 0 order by x->>'path' limit 1 \gset
select (x->>'id') as cb, (x->>'weight')::numeric as wb from jsonb_array_elements((:'vista'::jsonb)->'destinos') x
 where (x->>'weight')::numeric > 0 and split_part(x->>'path', '.', 2) <> split_part((select y->>'path' from jsonb_array_elements((:'vista'::jsonb)->'destinos') y where y->>'id' = :'ca'), '.', 2)
 order by x->>'path' limit 1 \gset
select set_config('t.ca', :'ca', false) is not null as ok, set_config('t.cb', :'cb', false) is not null as ok2,
       set_config('t.wa', :'wa', false) is not null as ok3, set_config('t.wb', :'wb', false) is not null as ok4;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select prorratear(:'company_a', jsonb_build_object('date', current_date, 'destino', 'cif', 'basis', 'hectareas',
  'center_ids', jsonb_build_array(:'ca', :'cb'), 'line_ids', jsonb_build_array(:'l1'))) as pid \gset
select set_config('t.pid', :'pid', false) is not null as ok;
reset role;
do $$
declare pid uuid := current_setting('t.pid')::uuid; wa numeric := current_setting('t.wa')::numeric; wb numeric := current_setting('t.wb')::numeric;
        ea numeric := round(100 * wa / (wa + wb), 2); eid uuid;
begin
  if (select basis from prorrateos where id = pid) <> 'hectareas' then raise exception 'FALLO: base guardada'; end if;
  if (select sum(amount) from cost_movements where source_type = 'prorrateo' and source_id = pid and cost_center_id = current_setting('t.ca')::uuid) <> ea then
    raise exception 'FALLO: monto en A (esperado %)', ea; end if;
  if (select sum(amount) from cost_movements where source_type = 'prorrateo' and source_id = pid) <> 100 then raise exception 'FALLO: total'; end if;
  select id into eid from accounting_entries where source = 'prorrateo' and source_id = pid;
  if (select description from accounting_entries where id = eid) not like '%(CIF) · por hectáreas%' then raise exception 'FALLO: concepto (%)', (select description from accounting_entries where id = eid); end if;
  if (select status from accounting_entries where id = eid) <> 'listo' then raise exception 'FALLO: diario'; end if;
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select anular_prorrateo(:'pid', 'prueba');

-- Base sin datos (muestreos del mes en una camaronera sin muestreos): no prorratea si todo es cero.
\set ON_ERROR_STOP off
select prorratear(:'company_a', jsonb_build_object('destino', 'cif', 'basis', 'muestreos',
  'center_ids', jsonb_build_array(:'ca'), 'line_ids', jsonb_build_array(:'l1')));
\set ON_ERROR_STOP on
reset role;
\echo 'prorrateo_cif_base_test OK'
