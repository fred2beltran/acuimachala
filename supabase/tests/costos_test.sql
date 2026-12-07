\set ON_ERROR_STOP on
-- Control de costos (0007 a 0009): 5 niveles Empresa > Camaronera > Piscina > Corrida > Etapa,
-- libro, prorrateo, cierre, lotes y API del ERP. Corre después de rls_test.sql.

reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
select id as company_b from companies where name = 'Camaronera B' \gset
select id as cycle_a from cycles where company_id = :'company_a' order by created_at limit 1 \gset

set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
-- Camaronera 12 y sus piscinas (en la camaronera 22 puede haber otra "P1").
insert into farms(company_id, code, name) values (:'company_a', '12', 'Camaronera 12') returning id as farm12 \gset
insert into farms(company_id, code, name) values (:'company_a', '22', 'Camaronera 22') returning id as farm22 \gset
update ponds set farm_id = :'farm12' where company_id = :'company_a' and name in ('P1', 'P2', 'P3');
insert into ponds(company_id, farm_id, name, hectares) values (:'company_a', :'farm22', 'P1', 4);
reset role;

do $$ declare cid uuid := (select id from companies where name = 'Camaronera A'); begin
  if (select path from cost_centers where company_id = cid and parent_id is null) <> '1' then raise exception 'FALLO: la raíz debe ser 1'; end if;
  if not exists (select 1 from cost_centers where company_id = cid and path = '1.12' and erp_code = '1.12' and depth = 1) then raise exception 'FALLO: camaronera 12'; end if;
  if not exists (select 1 from cost_centers where company_id = cid and path = '1.12.001' and erp_code = '1.12.001') then raise exception 'FALLO: piscina 1.12.001'; end if;
  if not exists (select 1 from cost_centers where company_id = cid and path = '1.22.001') then raise exception 'FALLO: piscina 1.22.001'; end if;
  if not exists (select 1 from cost_centers where company_id = cid and path = '1.12.001.2609' and depth = 3 and cycle_id is not null) then
    raise exception 'FALLO: corrida 1.12.001.2609 (hay: %)', (select string_agg(path, ', ') from cost_centers where company_id = cid and cycle_id is not null); end if;
  if (select count(*) from cost_centers where company_id = cid and path like '1.12.001.2609.%' and kind = 'etapa' and depth = 4 and erp_code = path) <> 6 then
    raise exception 'FALLO: la corrida debe tener 6 etapas con su código'; end if;
  if (select string_agg(name, ',' order by depth) from cost_center_levels where company_id = cid) <> 'Empresa,Camaronera,Piscina,Corrida,Etapa de la corrida' then
    raise exception 'FALLO: niveles'; end if;
end $$;

-- Libro: larva 3500 en Siembra (20) y alimento 150 + 160 en Engorde (30).
do $$ declare cid uuid := (select id from companies where name = 'Camaronera A'); begin
  if (select sum(m.amount) from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.company_id = cid and c.path like '1.12.001.2609.%') <> 3810 then
    raise exception 'FALLO: costo de la corrida (esperado 3810)'; end if;
  if (select sum(m.amount) from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.company_id = cid and c.path = '1.12.001.2609.20') <> 3500 then
    raise exception 'FALLO: larva fuera de Siembra'; end if;
  if (select sum(m.amount) from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.company_id = cid and c.path = '1.12.001.2609.30' and m.phase_code = '30') <> 310 then
    raise exception 'FALLO: alimento fuera de Engorde'; end if;
end $$;

set role authenticated;
insert into expenses(company_id, cycle_id, date, category, amount) values (:'company_a', :'cycle_a', '2026-09-10', 'energia', 90);
update feedings set cost = 200 where cycle_id = :'cycle_a' and cost = 150;
reset role;
do $$ begin
  if (select sum(m.amount) from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path like '1.12.001.2609.%') <> 3950 then
    raise exception 'FALLO: costo tras cambios (esperado 3950)'; end if;
end $$;
set role authenticated;

-- Servicio de la camaronera: 1.12.903.0001.01 Bombeo y canales (se crea con la camaronera, 0035).
select id as farm12_node from cost_centers where farm_id = :'farm12' \gset
select id as bombeo from cost_centers where path = '1.12.903.0001.01' \gset
reset role;
delete from allocation_rules where company_id = :'company_a';
set role authenticated;

-- No se registra costo en la camaronera ni en la corrida (agrupan).
\set ON_ERROR_STOP off
insert into cost_movements(company_id, cost_center_id, cost_element_id, date, amount, source_type)
  values (:'company_a', :'farm12_node', (select id from cost_elements where company_id = :'company_a' and code = 'COMB'), '2026-09-15', 10, 'manual');
insert into cost_movements(company_id, cost_center_id, cost_element_id, date, amount, source_type)
  values (:'company_a', (select id from cost_centers where cycle_id = :'cycle_a'), (select id from cost_elements where company_id = :'company_a' and code = 'COMB'), '2026-09-15', 11, 'manual');
\set ON_ERROR_STOP on
do $$ begin
  if exists (select 1 from cost_movements where amount in (10, 11) and source_type = 'manual') then raise exception 'FALLO: costo en un agrupador'; end if;
end $$;

-- Combustible del bombeo y una corrida en P2 para repartir.
insert into cost_movements(company_id, cost_center_id, cost_element_id, date, qty, unit, amount, source_type, document_ref)
  values (:'company_a', :'bombeo', (select id from cost_elements where company_id = :'company_a' and code = 'COMB'), '2026-09-15', 300, 'gal', 1000, 'manual', 'FAC-001');
insert into cycles(company_id, pond_id, stocking_date, larvae_stocked, larvae_cost)
  values (:'company_a', (select id from ponds where name = 'P2' and farm_id = :'farm12'), '2026-09-16', 500000, 1000);

insert into allocation_rules(company_id, name, from_center_id, basis, valid_from)
  values (:'company_a', 'Bombeo', :'bombeo', 'hectareas_dia', '2026-01-01');
select run_allocation(:'company_a', '2026-09-01') as run1 \gset
select run_allocation(:'company_a', '2026-09-01') as run2 \gset
reset role;
do $$ declare a1 numeric; a2 numeric; cid uuid := (select id from companies where name = 'Camaronera A'); begin
  if (select coalesce(sum(amount), 0) from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path = '1.12.903.0001.01') <> 0 then
    raise exception 'FALLO: bombeo no quedó en cero'; end if;
  if (select count(*) from allocation_runs where company_id = cid and status = 'aplicado') <> 1 then raise exception 'FALLO: un solo prorrateo aplicado'; end if;
  -- P1: 8,5 ha × 30 días = 255; P2: 5 ha × 15 días = 75 → 772,73 y 227,27 en Engorde.
  select sum(amount) into a1 from cost_movements m join cost_centers c on c.id = m.cost_center_id where m.source_type = 'allocation' and c.path = '1.12.001.2609.30';
  select sum(amount) into a2 from cost_movements m join cost_centers c on c.id = m.cost_center_id where m.source_type = 'allocation' and c.path = '1.12.002.2609.30';
  if a1 is distinct from 772.73 or a2 is distinct from 227.27 then raise exception 'FALLO: reparto % y %', a1, a2; end if;
end $$;
set role authenticated;

-- La corrida empieza con la preparación (0033): su costo va directo a la etapa 10; la siembra llega después.
insert into cycles(company_id, pond_id, start_date)
  values (:'company_a', (select id from ponds where name = 'P3' and farm_id = :'farm12'), '2026-09-20') returning id as cycle_p3 \gset
insert into cost_movements(company_id, cost_center_id, cost_element_id, date, amount, source_type)
  values (:'company_a', (select id from cost_centers where path = '1.12.003.2609.10' and company_id = :'company_a'),
          (select id from cost_elements where company_id = :'company_a' and code = 'PREP'), '2026-09-20', 400, 'manual');
update cycles set stocking_date = '2026-09-25', larvae_stocked = 400000, larvae_cost = 0 where id = :'cycle_p3';
reset role;
do $$ begin
  if not exists (select 1 from cost_centers where path = '1.12.003.2609' and name = 'CAM 12. PISCINA 03. CORRIDA 20-09-2026') then raise exception 'FALLO: nombre de la corrida'; end if;
  if not exists (select 1 from cost_centers where path = '1.12.003.2609.10' and name = 'CAM 12. PISCINA 03. PREPARACION') then raise exception 'FALLO: nombre de la etapa'; end if;
  if (select sum(amount) from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path = '1.12.003.2609.10') <> 400 then raise exception 'FALLO: etapa 10 sin preparación'; end if;
end $$;
set role authenticated;

-- Lote: debe cuadrar y tener cuentas.
select create_journal_batch(:'company_a', '2026-09-01', 'costos',
  '[{"line_no":1,"date":"2026-09-30","account_code":"1.1.01","cost_center_code":"1.12.001.2609.30","debit":100,"credit":0,"description":"x","source_movement_ids":[]},
    {"line_no":2,"date":"2026-09-30","account_code":"","cost_center_code":"1.12.001.2609.30","debit":0,"credit":100,"description":"y"}]'::jsonb) as batch1 \gset
\set ON_ERROR_STOP off
select approve_journal_batch(:'batch1');
\set ON_ERROR_STOP on
select create_journal_batch(:'company_a', '2026-09-01', 'costos',
  '[{"line_no":1,"date":"2026-09-30","account_code":"1.1.01","cost_center_code":"1.12.001.2609.30","debit":100,"credit":0,"description":"x"},
    {"line_no":2,"date":"2026-09-30","account_code":"1.1.02","cost_center_code":"1.12.001.2609.30","debit":0,"credit":100,"description":"y"}]'::jsonb) as batch2 \gset
reset role;
do $$ begin
  if (select count(*) from journal_batches) <> 1 then raise exception 'FALLO: el borrador anterior debía reemplazarse'; end if;
  if (select status from journal_batches) <> 'borrador' then raise exception 'FALLO: lote sin cuenta aprobado'; end if;
end $$;
set role authenticated;
select approve_journal_batch(:'batch2');

-- Cierre: con el mes cerrado no se registra ni se edita.
select close_cost_period(:'company_a', '2026-09-15');
\set ON_ERROR_STOP off
update feedings set cost = 999 where cycle_id = :'cycle_a';
insert into cost_movements(company_id, cost_center_id, cost_element_id, date, amount, source_type)
  values (:'company_a', :'bombeo', (select id from cost_elements where company_id = :'company_a' and code = 'COMB'), '2026-09-20', 5, 'manual');
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if exists (select 1 from feedings where cost = 999) then raise exception 'FALLO: se editó un mes cerrado'; end if;
  if exists (select 1 from cost_movements where amount = 5) then raise exception 'FALLO: se registró en un mes cerrado'; end if;
end $$;

-- Segunda corrida de P2 en el mismo año: 2611.
set role authenticated;
update cycles set closed_at = '2026-10-20' where pond_id = (select id from ponds where name = 'P2' and farm_id = :'farm12') and closed_at is null;
insert into cycles(company_id, pond_id, stocking_date, larvae_stocked, larvae_cost)
  values (:'company_a', (select id from ponds where name = 'P2' and farm_id = :'farm12'), '2026-11-01', 300000, 900);
reset role;
do $$ begin
  if not exists (select 1 from cost_centers where path = '1.12.002.2611' and erp_code = '1.12.002.2611') then raise exception 'FALLO: corrida 2611'; end if;
  if (select m.phase_code from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path = '1.12.002.2611.20' and m.source_type = 'stocking') <> '20' then
    raise exception 'FALLO: fase de la larva'; end if;
end $$;

-- B no ve los costos de A ni corre su prorrateo; campo no ve costos.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
do $$ begin
  if (select count(*) from cost_movements) <> 0 then raise exception 'FALLO: B ve movimientos de A'; end if;
  if (select count(*) from farms where name like 'Camaronera 1%') <> 0 then raise exception 'FALLO: B ve camaroneras de A'; end if;
  if (select count(*) from journal_batches) <> 0 then raise exception 'FALLO: B ve lotes de A'; end if;
end $$;
\set ON_ERROR_STOP off
select run_allocation(:'company_a', '2026-10-01');
\set ON_ERROR_STOP on
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000c', false);
do $$ begin
  if (select count(*) from cost_movements) <> 0 then raise exception 'FALLO: campo ve costos'; end if;
  if (select count(*) from farms) = 0 then raise exception 'FALLO: campo debe ver las camaroneras'; end if;
end $$;

-- API del ERP.
reset role;
insert into erp_api_keys(company_id, name, key_prefix, key_hash) values (:'company_a', 'ERP', 'acm_test', repeat('ab', 32));
set role anon;
\set ON_ERROR_STOP off
select erp_list_batches(repeat('cd', 32), 'aprobado');
select cost_post_batch(:'batch2', 'X', null);
\set ON_ERROR_STOP on
select jsonb_array_length(erp_list_batches(repeat('ab', 32), 'aprobado')) as listed \gset
select (erp_list_batches(repeat('ab', 32), null)->0->>'idempotency_key') as idem \gset
select erp_ack_batch(repeat('ab', 32), :'batch2', :'idem', 'AS-2026-0915') is not null as ack1 \gset
select erp_ack_batch(repeat('ab', 32), :'batch2', :'idem', 'AS-2026-0915') ->> 'repetido' as ack2 \gset
select erp_sync_accounts(repeat('ab', 32), '[{"code":"1.1.01","name":"Activos biológicos en proceso","postable":true}]') as synced \gset
select jsonb_array_length(erp_cost_centers(repeat('ab', 32))) > 10 as has_centers \gset
select (erp_cycle_cost(repeat('ab', 32), :'cycle_a')->>'total_cost')::numeric as cycle_cost \gset
reset role;
do $$ begin
  if (select status from journal_batches) <> 'contabilizado' then raise exception 'FALLO: el ERP no confirmó'; end if;
  if (select status from cost_periods) <> 'exportado' then raise exception 'FALLO: mes no exportado'; end if;
end $$;
select :listed = 1 and :'ack2' = 'true' and :'has_centers' = 't' and :cycle_cost = 4722.73 as api_ok \gset
\if :api_ok
\else
  \echo 'FALLO: respuestas de la API del ERP' :listed :ack2 :has_centers :cycle_cost
  select 1/0;
\endif

set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
\set ON_ERROR_STOP off
select reopen_cost_period(:'company_a', '2026-09-01');
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if (select status from cost_periods) <> 'exportado' then raise exception 'FALLO: se reabrió un mes exportado'; end if;
end $$;

delete from companies where name = 'Camaronera B';
\echo 'OK: control de costos'
