\set ON_ERROR_STOP on
-- 0046: prorrateo de un descargo sin centro de costo a los centros CIF (901 a 905).

reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
select id as wh from warehouses where company_id = :'company_a' limit 1 \gset
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', current_date,
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'GASO', 'item_name', 'Diésel CIF', 'unit', 'kg', 'unit_name', 'GALON', 'qty', 10, 'unit_cost', 10, 'kind', 'insumo'))))->>'id') as d1 \gset
select confirm_feed_issue(:'d1', '{"GASO": 50}') is not null as ok;
select issue_line_id as l1 from prorrateo_pendientes where issue_id = :'d1' \gset

-- Vista previa a CIF: lista los últimos niveles 90X.0001.01 de las camaroneras.
select prorrateo_vista(:'company_a', jsonb_build_object('destino', 'cif', 'line_ids', jsonb_build_array(:'l1'))) as vista \gset
select set_config('t.vista', :'vista', false) is not null as ok;
reset role;
do $$ declare v jsonb := current_setting('t.vista')::jsonb; x jsonb; begin
  if jsonb_array_length(v->'destinos') < 5 then raise exception 'FALLO: faltan centros CIF (%)', v; end if;
  for x in select * from jsonb_array_elements(v->'destinos') loop
    if (x->>'path') !~ '\.90[1-5]\.0001\.01$' then raise exception 'FALLO: centro CIF que no es el último nivel (%)', x->>'path'; end if;
  end loop;
end $$;
select c.id as c901, c.path as p901 from cost_centers c where c.company_id = :'company_a' and c.path ~ '\.901\.0001\.01$' order by c.path limit 1 \gset
select c.id as c903, c.path as p903 from cost_centers c where c.company_id = :'company_a' and c.path ~ '\.903\.0001\.01$' order by c.path limit 1 \gset
select set_config('t.c901', :'c901', false) is not null as ok;
select set_config('t.c903', :'c903', false) is not null as ok;
select set_config('t.p901', :'p901', false) is not null as ok;
select set_config('t.l1', :'l1', false) is not null as ok;

-- Prorratear a dos centros CIF: 100,00 en partes iguales.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select prorratear(:'company_a', jsonb_build_object('date', current_date, 'destino', 'cif', 'note', 'Diésel de bombeo',
  'center_ids', jsonb_build_array(:'c901', :'c903'), 'line_ids', jsonb_build_array(:'l1'))) as pid \gset
select set_config('t.pid', :'pid', false) is not null as ok;
reset role;
do $$
declare pid uuid := current_setting('t.pid')::uuid; eid uuid;
begin
  if (select destino from prorrateos where id = pid) <> 'cif' then raise exception 'FALLO: destino'; end if;
  if exists (select 1 from prorrateo_pendientes where issue_line_id = current_setting('t.l1')::uuid) then raise exception 'FALLO: sigue pendiente'; end if;
  if (select sum(amount) from cost_movements where source_type = 'prorrateo' and source_id = pid and cost_center_id = current_setting('t.c901')::uuid) <> 50 then raise exception 'FALLO: costo en 901'; end if;
  if (select sum(amount) from cost_movements where source_type = 'prorrateo' and source_id = pid and cost_center_id = current_setting('t.c903')::uuid) <> 50 then raise exception 'FALLO: costo en 903'; end if;
  if exists (select 1 from prorrateo_lineas where prorrateo_id = pid and (cycle_id is not null or center_id is null)) then raise exception 'FALLO: líneas CIF'; end if;
  select id into eid from accounting_entries where source = 'prorrateo' and source_id = pid;
  if (select status from accounting_entries where id = eid) <> 'listo' then raise exception 'FALLO: diario (%)', (select missing from accounting_entries where id = eid); end if;
  -- Debe: cuenta del producto con el centro CIF; haber: la misma cuenta sin centro.
  if (select sum(debit) from accounting_entry_lines where entry_id = eid and account_code = '5.1.01.01.001' and cost_center_code = current_setting('t.p901')) <> 50 then raise exception 'FALLO: debe CIF'; end if;
  if exists (select 1 from accounting_entry_lines where entry_id = eid and debit > 0 and account_code = '1.2.03.01.001') then raise exception 'FALLO: CIF no va a animales vivos'; end if;
  if (select sum(credit) from accounting_entry_lines where entry_id = eid and account_code = '5.1.01.01.001' and cost_center_code is null) <> 100 then raise exception 'FALLO: haber'; end if;
  if (select description from accounting_entries where id = eid) not like 'Prorrateo PRO-%CIF%2 centros%Diésel de bombeo' then raise exception 'FALLO: concepto (%)', (select description from accounting_entries where id = eid); end if;
end $$;

-- Recálculo del ERP: el costo nuevo sigue en los centros CIF.
update feed_issue_lines set unit_cost = 12 where id = :'l1';
select erp_cost_reprorate(:'pid');
do $$ declare pid uuid := current_setting('t.pid')::uuid; begin
  if (select sum(amount) from cost_movements where source_type = 'prorrateo' and source_id = pid and cost_center_id = current_setting('t.c903')::uuid) <> 60 then raise exception 'FALLO: recálculo CIF'; end if;
end $$;

-- Anular: el costo sale de los CIF y el descargo vuelve a pendiente.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select anular_prorrateo(:'pid', 'prueba');
reset role;
do $$ declare pid uuid := current_setting('t.pid')::uuid; begin
  if exists (select 1 from cost_movements where source_type = 'prorrateo' and source_id = pid) then raise exception 'FALLO: el costo sigue'; end if;
  if not exists (select 1 from prorrateo_pendientes where issue_line_id = current_setting('t.l1')::uuid) then raise exception 'FALLO: no volvió a pendiente'; end if;
end $$;

-- Sin centros CIF elegidos que existan: no prorratea.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
\set ON_ERROR_STOP off
select prorratear(:'company_a', jsonb_build_object('destino', 'cif', 'center_ids', jsonb_build_array('00000000-0000-0000-0000-000000000000'), 'line_ids', jsonb_build_array(:'l1')));
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if not exists (select 1 from prorrateo_pendientes where issue_line_id = current_setting('t.l1')::uuid) then raise exception 'FALLO: prorrateó sin centros'; end if;
end $$;
\echo 'prorrateo_cif_test OK'
