\set ON_ERROR_STOP on
-- 0055: los CIF de la camaronera 52 (120,00 en el 903, de liquidacion_cif_test.sql) se rehacen «a corridas»,
-- incluida P02 cerrada el 06/12. Caso de Freddy: anular el prorrateo a CIF y prorratear de nuevo a las corridas.
reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
select id as f52 from farms where company_id = :'company_a' and code = '52' \gset
select y.id as cy1 from cycles y join ponds p on p.id = y.pond_id where p.farm_id = :'f52' and p.name = 'P01' \gset
select y.id as cy2 from cycles y join ponds p on p.id = y.pond_id where p.farm_id = :'f52' and p.name = 'P02' \gset
select r.id as pcif from prorrateos r where r.company_id = :'company_a' and r.destino = 'cif' and r.status = 'aplicado' and r.farm_id is null
   and exists (select 1 from prorrateo_lineas l join cost_centers c on c.id = l.center_id join cost_centers f on f.farm_id = :'f52' where l.prorrateo_id = r.id and c.path like f.path || '.%')
 order by r.created_at desc limit 1 \gset
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select anular_prorrateo(:'pcif', 'rehacer a corridas');
select issue_line_id as l1 from prorrateo_pendientes where company_id = :'company_a' and amount = 120 limit 1 \gset
-- Vista: P01 abierta 5 ha × 14 días = 70 y P02 cerrada el 06/12: 5 ha × 6 días = 30.
select prorrateo_vista(:'company_a', jsonb_build_object('date', '2026-12-14', 'farm_id', :'f52', 'basis', 'hectareas_dia', 'line_ids', jsonb_build_array(:'l1'))) as vista \gset
select prorratear(:'company_a', jsonb_build_object('date', '2026-12-14', 'farm_id', :'f52', 'basis', 'hectareas_dia', 'stage', '30',
  'line_ids', jsonb_build_array(:'l1'))) as pid \gset
select string_agg(saldo || '/' || diario_saldo, ',') as cq from cuadre_corridas(array[:'cy1'::uuid, :'cy2'::uuid]) \gset
reset role;
select set_config('t.vista', :'vista', false) is not null as a, set_config('t.pid', :'pid', false) is not null as b,
       set_config('t.cy1', :'cy1', false) is not null as c, set_config('t.cy2', :'cy2', false) is not null as d,
       set_config('t.cq', :'cq', false) is not null as e;
do $$
declare v jsonb := current_setting('t.vista')::jsonb; pid uuid := current_setting('t.pid')::uuid;
        cy1 uuid := current_setting('t.cy1')::uuid; cy2 uuid := current_setting('t.cy2')::uuid; lns text;
begin
  if jsonb_array_length(v->'destinos') <> 2 then raise exception 'FALLO: la vista debe traer P01 y P02 cerrada (%)', v; end if;
  if not exists (select 1 from jsonb_array_elements(v->'destinos') x where x->>'label' like '%cerrada 06/12/2026') then raise exception 'FALLO: etiqueta de cerrada (%)', v; end if;
  if (select sum(amount) from cost_movements where source_type = 'prorrateo' and source_id = pid and cost_center_id = cost_stage(cy1, '30')) <> 84 then raise exception 'FALLO: P01 recibe 84'; end if;
  if (select sum(amount) from cost_movements where source_type = 'prorrateo' and source_id = pid and cost_center_id = cost_stage(cy2, '30')) <> 36 then raise exception 'FALLO: P02 recibe 36'; end if;
  -- La final de P01 (sin ERP) recoge su parte; P02 cerrada la manda al cierre.
  if (select cost from harvests where cycle_id = cy1 and voided_at is null) <> 354.10 + 84 then raise exception 'FALLO: final de P01 (%)', (select cost from harvests where cycle_id = cy1 and voided_at is null); end if;
  if (select amount from corrida_ajustes where cycle_id = cy2 and kind = 'cierre' and status = 'activo') <> 36 then raise exception 'FALLO: cierre de P02'; end if;
  if (select sum(saldo) from corrida_saldos(cy1, null, null, null)) <> 0 or (select sum(saldo) from corrida_saldos(cy2, null, null, null)) <> 0 then raise exception 'FALLO: saldos'; end if;
  if current_setting('t.cq') <> '0.00/0.00,0.00/0.00' then raise exception 'FALLO: cuadre (%)', current_setting('t.cq'); end if;
  -- Diario de la cosecha final de P01: el debe suma el CIF.
  if (select e.total_debit from accounting_entries e join harvests h on h.id = e.source_id where e.source = 'cosecha' and h.cycle_id = cy1 and h.voided_at is null) <> 438.10 then
    raise exception 'FALLO: diario de cosecha sin el CIF'; end if;
  select string_agg(account_code || ' ' || debit || '/' || credit, ', ' order by line_no) into lns
    from accounting_entry_lines l join accounting_entries e on e.id = l.entry_id where e.source = 'prorrateo' and e.source_id = pid;
  if lns not like '%1.2.03.01.001 84.00/0.00%' or lns not like '%1.2.03.01.001 36.00/0.00%' or lns not like '%5.2.01.02.004 0.00/120.00%' then raise exception 'FALLO: diario del prorrateo (%)', lns; end if;
end $$;
-- Anular: la final vuelve a 354,10 y el cierre de P02 se quita.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select anular_prorrateo(:'pid', 'prueba');
reset role;
do $$ declare cy1 uuid := current_setting('t.cy1')::uuid; cy2 uuid := current_setting('t.cy2')::uuid; begin
  if (select cost from harvests where cycle_id = cy1 and voided_at is null) <> 354.10 then raise exception 'FALLO: anular no devolvió la final'; end if;
  if exists (select 1 from corrida_ajustes where cycle_id = cy2 and kind = 'cierre' and status = 'activo' and amount <> 0) then raise exception 'FALLO: cierre tras anular'; end if;
end $$;
-- Una corrida cerrada el mes anterior no recibe.
reset role;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select count(*) as n_ene from prorrateo_pesos(:'company_a', jsonb_build_object('date', '2027-01-10', 'farm_id', :'f52', 'basis', 'iguales', 'cycle_ids', jsonb_build_array(:'cy2'))) \gset
select set_config('t.n', :'n_ene', false) is not null as ok;
do $$ begin if current_setting('t.n')::int <> 0 then raise exception 'FALLO: cerrada en diciembre recibe en enero'; end if; end $$;
select 'prorrateo_cerradas_test OK' as resultado;
