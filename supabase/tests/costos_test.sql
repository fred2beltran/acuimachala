\set ON_ERROR_STOP on
-- Control de costos (0007): árbol, libro, prorrateo, cierre, lotes y API del ERP.
-- Corre después de rls_test.sql (usa sus empresas y usuarios).

reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
select id as company_b from companies where name = 'Camaronera B' \gset
select id as cycle_a from cycles where company_id = :'company_a' order by created_at limit 1 \gset

-- El relleno y los triggers crearon raíz, piscinas, preparación y corridas.
do $$ declare cid uuid := (select id from companies where name = 'Camaronera A'); begin
  if (select count(*) from cost_centers where company_id = cid and parent_id is null) <> 1 then raise exception 'FALLO: sin raíz'; end if;
  if (select count(*) from cost_centers where company_id = cid and kind = 'preparacion') <> (select count(*) from ponds where company_id = cid) then
    raise exception 'FALLO: falta preparación por piscina'; end if;
  if (select count(*) from cost_centers where company_id = cid and cycle_id is not null) <> (select count(*) from cycles where company_id = cid) then
    raise exception 'FALLO: falta corrida por ciclo'; end if;
  if (select count(*) from cost_elements where company_id = cid) < 10 then raise exception 'FALLO: sin elementos'; end if;
end $$;

-- Libro: larva 3500 + alimento 150 + 160 en la corrida del ciclo A.
do $$ declare total numeric; begin
  select sum(m.amount) into total from cost_movements m join cost_centers c on c.id = m.cost_center_id
    where c.cycle_id = (select id from cycles where company_id = (select id from companies where name = 'Camaronera A') order by created_at limit 1);
  if total <> 3810 then raise exception 'FALLO: costo de la corrida % (esperado 3810)', total; end if;
end $$;

set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);

-- Gasto de un ciclo y cambio de costo se reflejan en el libro.
insert into expenses(company_id, cycle_id, date, category, amount) values (:'company_a', :'cycle_a', '2026-09-10', 'energia', 90) returning id as exp_a \gset
update feedings set cost = 200 where cycle_id = :'cycle_a' and cost = 150;
reset role;
do $$ declare total numeric; begin
  select sum(m.amount) into total from cost_movements m join cost_centers c on c.id = m.cost_center_id
    where c.cycle_id = (select id from cycles where company_id = (select id from companies where name = 'Camaronera A') order by created_at limit 1);
  if total <> 3950 then raise exception 'FALLO: costo tras cambios % (esperado 3950)', total; end if;
  if not exists (select 1 from cost_movements m join cost_elements e on e.id = m.cost_element_id where e.code = 'ENERG' and m.amount = 90) then
    raise exception 'FALLO: gasto de energía sin elemento ENERG'; end if;
end $$;
set role authenticated;

-- Árbol de más niveles: granja y sector, y la piscina P2 se mueve al sector.
select id as root_a from cost_centers where company_id = :'company_a' and parent_id is null \gset
insert into cost_centers(company_id, parent_id, code, name, kind) values (:'company_a', :'root_a', 'G1', 'Granja 1', 'agrupador') returning id as granja \gset
insert into cost_centers(company_id, parent_id, code, name, kind) values (:'company_a', :'granja', 'S1', 'Sector 1', 'agrupador') returning id as sector \gset
insert into cost_centers(company_id, parent_id, code, name, kind) values (:'company_a', :'sector', 'BOMBEO', 'Estación de bombeo', 'servicio') returning id as bombeo \gset
update cost_centers set parent_id = :'sector' where company_id = :'company_a' and kind = 'productivo' and pond_id = (select id from ponds where name = 'P1' and company_id = :'company_a');
do $$ begin
  if not exists (select 1 from cost_centers where path like 'EMP.G1.S1.P1.C%' and depth = 4) then raise exception 'FALLO: la corrida no heredó el path nuevo'; end if;
  if not exists (select 1 from cost_centers where path = 'EMP.G1.S1.P1.PREP') then raise exception 'FALLO: preparación sin path nuevo'; end if;
end $$;

-- No se registra costo en un agrupador.
\set ON_ERROR_STOP off
insert into cost_movements(company_id, cost_center_id, cost_element_id, date, amount, source_type)
  values (:'company_a', :'sector', (select id from cost_elements where company_id = :'company_a' and code = 'COMB'), '2026-09-15', 10, 'manual');
\set ON_ERROR_STOP on
do $$ begin
  if exists (select 1 from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.code = 'S1') then
    raise exception 'FALLO: se registró costo en un agrupador'; end if;
end $$;

-- Combustible de bombeo (servicio) y un segundo ciclo en P2 para repartir.
insert into cost_movements(company_id, cost_center_id, cost_element_id, date, qty, unit, amount, source_type, document_ref)
  values (:'company_a', :'bombeo', (select id from cost_elements where company_id = :'company_a' and code = 'COMB'), '2026-09-15', 300, 'gal', 1000, 'manual', 'FAC-001');
insert into cycles(company_id, pond_id, stocking_date, larvae_stocked, larvae_cost)
  values (:'company_a', (select id from ponds where name = 'P2' and company_id = :'company_a'), '2026-09-16', 500000, 1000) returning id as cycle_a2 \gset

-- Regla: bombeo por hectáreas-día a las corridas de toda la empresa.
insert into allocation_rules(company_id, name, from_center_id, basis, valid_from)
  values (:'company_a', 'Bombeo', :'bombeo', 'hectareas_dia', '2026-01-01');
select run_allocation(:'company_a', '2026-09-01') as run1 \gset
select run_allocation(:'company_a', '2026-09-01') as run2 \gset
reset role;
do $$ declare b numeric; a1 numeric; a2 numeric; cid uuid := (select id from companies where name = 'Camaronera A'); begin
  select coalesce(sum(amount), 0) into b from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.code = 'BOMBEO' and c.company_id = cid;
  if b <> 0 then raise exception 'FALLO: bombeo no quedó en cero (%)', b; end if;
  if (select count(*) from allocation_runs where company_id = cid and status = 'aplicado') <> 1 then raise exception 'FALLO: debe quedar un solo prorrateo aplicado'; end if;
  -- P1: 8,5 ha × 30 días = 255; P2: 5 ha × 15 días = 75 → 1000 × 255/330 = 772,73 y 227,27
  select sum(amount) into a1 from cost_movements m join cost_centers c on c.id = m.cost_center_id where m.source_type = 'allocation' and c.path like 'EMP.G1.S1.P1.C%';
  select sum(amount) into a2 from cost_movements m join cost_centers c on c.id = m.cost_center_id where m.source_type = 'allocation' and c.path like 'EMP.P2.C%';
  if a1 <> 772.73 or a2 <> 227.27 then raise exception 'FALLO: reparto % y % (esperado 772,73 y 227,27)', a1, a2; end if;
end $$;
set role authenticated;

-- Preparación: lo gastado en la piscina seca pasa a la corrida al sembrar.
insert into cost_movements(company_id, cost_center_id, cost_element_id, date, amount, source_type)
  values (:'company_a', (select id from cost_centers where path = 'EMP.P3.PREP' and company_id = :'company_a'),
          (select id from cost_elements where company_id = :'company_a' and code = 'PREP'), '2026-09-20', 400, 'manual');
insert into cycles(company_id, pond_id, stocking_date, larvae_stocked, larvae_cost)
  values (:'company_a', (select id from ponds where name = 'P3' and company_id = :'company_a'), '2026-09-25', 400000, 0);
reset role;
do $$ begin
  if (select sum(amount) from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path = 'EMP.P3.PREP') <> 0 then
    raise exception 'FALLO: la preparación no pasó a la corrida'; end if;
  if (select sum(amount) from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path like 'EMP.P3.C%') <> 400 then
    raise exception 'FALLO: la corrida de P3 no recibió la preparación'; end if;
end $$;
set role authenticated;

-- Lote de asientos: debe cuadrar y tener cuentas.
select create_journal_batch(:'company_a', '2026-09-01', 'costos',
  '[{"line_no":1,"date":"2026-09-30","account_code":"1.1.01","cost_center_code":"EMP.P1","debit":100,"credit":0,"description":"x","source_movement_ids":[]},
    {"line_no":2,"date":"2026-09-30","account_code":"","cost_center_code":"EMP.P1","debit":0,"credit":100,"description":"y"}]'::jsonb) as batch1 \gset
\set ON_ERROR_STOP off
select approve_journal_batch(:'batch1');
\set ON_ERROR_STOP on
select create_journal_batch(:'company_a', '2026-09-01', 'costos',
  '[{"line_no":1,"date":"2026-09-30","account_code":"1.1.01","cost_center_code":"EMP.P1","debit":100,"credit":0,"description":"x"},
    {"line_no":2,"date":"2026-09-30","account_code":"1.1.02","cost_center_code":"EMP.P1","debit":0,"credit":100,"description":"y"}]'::jsonb) as batch2 \gset
reset role;
do $$ begin
  if (select count(*) from journal_batches) <> 1 then raise exception 'FALLO: el borrador anterior debía reemplazarse'; end if;
  if (select status from journal_batches) <> 'borrador' then raise exception 'FALLO: lote sin cuenta no debía aprobarse'; end if;
end $$;
set role authenticated;
select approve_journal_batch(:'batch2');

-- Cierre: con el período cerrado no se registra ni se edita.
select close_cost_period(:'company_a', '2026-09-15');
\set ON_ERROR_STOP off
update feedings set cost = 999 where cycle_id = :'cycle_a';
insert into cost_movements(company_id, cost_center_id, cost_element_id, date, amount, source_type)
  values (:'company_a', :'bombeo', (select id from cost_elements where company_id = :'company_a' and code = 'COMB'), '2026-09-20', 5, 'manual');
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if exists (select 1 from feedings where cost = 999) then raise exception 'FALLO: se editó alimentación de un período cerrado'; end if;
  if exists (select 1 from cost_movements where amount = 5) then raise exception 'FALLO: se registró en un período cerrado'; end if;
end $$;

-- B no ve los costos de A ni puede correr su prorrateo.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
do $$ begin
  if (select count(*) from cost_movements) <> 0 then raise exception 'FALLO: B ve movimientos de A'; end if;
  if (select count(*) from cost_centers where company_id <> (select id from companies limit 1)) <> 0 then raise exception 'FALLO: B ve centros de A'; end if;
  if (select count(*) from journal_batches) <> 0 then raise exception 'FALLO: B ve lotes de A'; end if;
end $$;
\set ON_ERROR_STOP off
select run_allocation(:'company_a', '2026-10-01');
\set ON_ERROR_STOP on

-- El personal de campo no ve costos.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000c', false);
do $$ begin
  if (select count(*) from cost_movements) <> 0 then raise exception 'FALLO: campo ve costos'; end if;
end $$;

-- API del ERP: clave de servicio (hash) → lista, confirma (idempotente) y bloquea el período.
reset role;
insert into erp_api_keys(company_id, name, key_prefix, key_hash)
  values (:'company_a', 'ERP', 'acm_test', repeat('ab', 32));
set role anon;
\set ON_ERROR_STOP off
select erp_list_batches(repeat('cd', 32), 'aprobado');
select cost_post_batch(:'batch2', 'X', null);
\set ON_ERROR_STOP on
select jsonb_array_length(erp_list_batches(repeat('ab', 32), 'aprobado')) as listed \gset
select idempotency_key as idem from (select (erp_list_batches(repeat('ab', 32), null)->0->>'idempotency_key') as idempotency_key) x \gset
select erp_ack_batch(repeat('ab', 32), :'batch2', :'idem', 'AS-2026-0915');
select erp_ack_batch(repeat('ab', 32), :'batch2', :'idem', 'AS-2026-0915');
select erp_sync_accounts(repeat('ab', 32), '[{"code":"1.1.01","name":"Activos biológicos en proceso","postable":true}]');
select jsonb_array_length(erp_cost_centers(repeat('ab', 32))) > 5 as has_centers \gset
select (erp_cycle_cost(repeat('ab', 32), :'cycle_a')->>'total_cost')::numeric > 0 as has_cost \gset
reset role;
do $$ begin
  if (select status from journal_batches) <> 'contabilizado' then raise exception 'FALLO: el ERP no confirmó el lote'; end if;
  if (select status from cost_periods) <> 'exportado' then raise exception 'FALLO: el período no quedó exportado'; end if;
end $$;
select :listed = 1 and :'has_centers' = 't' and :'has_cost' = 't' as api_ok \gset
\if :api_ok
\else
  \echo 'FALLO: respuestas de la API del ERP'
  select 1/0;
\endif

-- Reabrir un período exportado no se permite.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
\set ON_ERROR_STOP off
select reopen_cost_period(:'company_a', '2026-09-01');
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if (select status from cost_periods) <> 'exportado' then raise exception 'FALLO: se reabrió un período exportado'; end if;
end $$;

-- Borrar una empresa entera sigue funcionando (cascadas sin bloqueos).
delete from companies where name = 'Camaronera B';
\echo 'OK: control de costos'
