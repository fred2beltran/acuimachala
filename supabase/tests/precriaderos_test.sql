\set ON_ERROR_STOP on
-- Pre-criaderos y transferencias biológicas (0034). Corre al final, con los bloqueos de 0028 activos.

reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
select id as wh from warehouses where company_id = :'company_a' limit 1 \gset
-- Cuentas del diario de transferencia: las sugeridas de 0034 (se cambian en Cuentas contables).
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);

-- Numeración: el pre-criadero 01 es 501; una piscina no puede usar 501.
insert into farms(company_id, code, name) values (:'company_a', '45', 'Camaronera 45') returning id as f12 \gset
insert into ponds(company_id, farm_id, name, hectares, kind) values (:'company_a', :'f12', 'PC01', 0.5, 'precriadero') returning id as pc1 \gset
insert into ponds(company_id, farm_id, name, hectares, kind, number) values (:'company_a', :'f12', 'PC02', 0.5, 'precriadero', 2) returning id as pc2 \gset
insert into ponds(company_id, farm_id, name, hectares, kind) values (:'company_a', :'f12', 'PC03', 0.5, 'precriadero') returning id as pc3 \gset
insert into ponds(company_id, farm_id, name, hectares, kind) values (:'company_a', :'f12', 'PC04', 0.5, 'precriadero') returning id as pc4 \gset
insert into ponds(company_id, farm_id, name, hectares) values (:'company_a', :'f12', 'P02', 5) returning id as p2 \gset
insert into ponds(company_id, farm_id, name, hectares) values (:'company_a', :'f12', 'P03', 5) returning id as p3 \gset
insert into ponds(company_id, farm_id, name, hectares) values (:'company_a', :'f12', 'P04', 5) returning id as p4 \gset
insert into ponds(company_id, farm_id, name, hectares) values (:'company_a', :'f12', 'P05', 5) returning id as p5 \gset
insert into ponds(company_id, farm_id, name, hectares) values (:'company_a', :'f12', 'P06', 5) returning id as p6 \gset
\set ON_ERROR_STOP off
insert into ponds(company_id, farm_id, name, hectares, number) values (:'company_a', :'f12', 'Mala', 5, 501);
insert into ponds(company_id, farm_id, name, hectares, kind, number) values (:'company_a', :'f12', 'PC mala', 1, 'precriadero', 7);
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if (select string_agg(number::text, ',' order by number) from ponds p join farms f on f.id = p.farm_id where f.code = '45') <> '2,3,4,5,6,501,502,503,504,507' then
    raise exception 'FALLO: números (%)', (select string_agg(name || '=' || number, ',' order by number) from ponds p join farms f on f.id = p.farm_id where f.code = '45'); end if;
  if exists (select 1 from ponds where name = 'Mala') then raise exception 'FALLO: piscina con número de pre-criadero'; end if;
  if not exists (select 1 from cost_centers where path = '1.45.501' and name = 'CAM 45. PRE-CRIADERO 01') then raise exception 'FALLO: 1.45.501'; end if;
end $$;
delete from ponds where name = 'PC mala';
set role authenticated;

-- Corridas (empiezan en la preparación) y siembra con larva en los pre-criaderos.
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'pc1', '2026-12-01') returning id as c_pc1 \gset
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'pc2', '2026-12-01') returning id as c_pc2 \gset
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'pc3', '2026-12-01') returning id as c_pc3 \gset
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'pc4', '2026-12-01') returning id as c_pc4 \gset
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'p2', '2026-12-01') returning id as c_p2 \gset
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'p3', '2026-12-01') returning id as c_p3 \gset
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'p4', '2026-12-01') returning id as c_p4 \gset
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'p5', '2026-12-01') returning id as c_p5 \gset
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'p6', '2026-12-01') returning id as c_p6 \gset
update cycles set stocking_date = '2026-12-02', larvae_stocked = 1000000, larvae_cost = 1000 where id in (:'c_pc1', :'c_pc2');
update cycles set stocking_date = '2026-12-02', larvae_stocked = 500000, larvae_cost = 400 where id in (:'c_pc3', :'c_pc4');
reset role;
do $$ begin
  if (select string_agg(code || ' ' || name, ',' order by code) from cost_centers where path like '1.45.501.2612.%' and kind = 'etapa') <>
     '10 CAM 45. PRE-CRIADERO 01. PREPARACION,20 CAM 45. PRE-CRIADERO 01. SIEMBRA LARVA,30 CAM 45. PRE-CRIADERO 01. LEVANTE / PRE-ENGORDE,40 CAM 45. PRE-CRIADERO 01. TRANSFERENCIA (SALIDA),50 CAM 45. PRE-CRIADERO 01. CIERRE DE LOTE,90 CAM 45. PRE-CRIADERO 01. AJUSTES AUTORIZADOS' then
    raise exception 'FALLO: etapas del pre-criadero'; end if;
  if (select name from cost_centers where path = '1.45.501.2612') <> 'CAM 45. PRE-CRIADERO 01. LOTE/CORRIDA 12-2026' then raise exception 'FALLO: nombre de la corrida del pre-criadero'; end if;
  if (select name from cost_centers where path = '1.45.002.2612.20') <> 'CAM 45. PISCINA 02. SIEMBRA / RECEPCION' then raise exception 'FALLO: etapa 20 de la piscina'; end if;
end $$;
set role authenticated;

-- Balanceado del levante: 1500 al pre-criadero 01 (va a 30).
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', '2026-12-04',
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'BALPC', 'item_name', 'Balanceado inicial', 'unit', 'saco', 'kind', 'alimento',
                                                'cycle_id', :'c_pc1', 'qty', 50, 'kg', 1250, 'unit_cost', 30)))))->>'id' as d1 \gset
select confirm_feed_issue(:'d1', '{"BALPC": 1000}') is not null as ok;

-- Caso 1: transferencia 1 a 1 (2500 de pre-cría → P02).
select (bio_transfer_create(jsonb_build_object('company_id', :'company_a', 'is_final', true, 'date', '2026-12-05', 'basis', 'juveniles',
  'lines', jsonb_build_array(jsonb_build_object('origin_cycle_id', :'c_pc1', 'dest_cycle_id', :'c_p2', 'juveniles', 900000, 'pounds', 99.21)))))->>'id' as t1 \gset
-- Engorde en la piscina: 500 de balanceado.
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', '2026-12-06',
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'BAL35', 'item_name', 'Balanceado 35%', 'unit', 'saco', 'kind', 'alimento',
                                                'cycle_id', :'c_p2', 'qty', 10, 'kg', 250, 'unit_cost', 50)))))->>'id' as d2 \gset
select confirm_feed_issue(:'d2', '{"BAL35": 1000}') is not null as ok;
reset role;
select set_config('t.t1', :'t1', false) is not null as ok;
do $$ declare t uuid := current_setting('t.t1')::uuid; begin
  if (select sum(m.amount) from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path like '1.45.501.2612%') <> 0 then
    raise exception 'FALLO caso 1: el pre-criadero no quedó en 0'; end if;
  if (select sum(m.amount) from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path like '1.45.002.2612%') <> 3000 then
    raise exception 'FALLO caso 1: la piscina 02 no acumula 3000 (%)', (select sum(m.amount) from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path like '1.45.002.2612%'); end if;
  if (select sum(m.amount) from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path = '1.45.002.2612.20') <> 2500 then
    raise exception 'FALLO caso 1: 2500 en 1.45.002.2612.20'; end if;
  if (select sum(m.amount) from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path = '1.45.501.2612.40') <> -2500 then
    raise exception 'FALLO caso 1: salida por 1.45.501.2612.40'; end if;
  -- Consolidado de la camaronera: lo transferido se anula (2500 de pre-cría + 500 de engorde = 3000, no 5500).
  if (select sum(m.amount) from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path like '1.45.%' and m.source_type = 'transferencia') <> 0
     or (select sum(m.amount) from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path like '1.45.501.%' or c.path like '1.45.002.%') <> 3000 then
    raise exception 'FALLO caso 1: el consolidado de la camaronera cuenta dos veces'; end if;
  if (select closed_at from cycles y join ponds p on p.id = y.pond_id where p.name = 'PC01') <> '2026-12-05' then raise exception 'FALLO caso 1: pre-criadero no cerrado'; end if;
  if (select origin_stocking_date from cycles y join ponds p on p.id = y.pond_id where p.name = 'P02' and p.farm_id = (select id from farms where code = '45')) <> '2026-12-02' then
    raise exception 'FALLO caso 1: fecha de siembra original'; end if;
  if (select (stocking_date, larvae_stocked, stocking_origin) from cycles y join ponds p on p.id = y.pond_id where p.name = 'P02' and p.farm_id = (select id from farms where code = '45'))
     <> ('2026-12-05'::date, 900000, 'transferencia'::text) then raise exception 'FALLO caso 1: siembra de la piscina'; end if;
  if (select (share_pct, cost) from bio_transfer_lines where transfer_id = t) <> (100::numeric, 2500::numeric) then raise exception 'FALLO caso 1: línea'; end if;
  -- Diario: Debe recepción CC piscina.20 / Haber liquidación CC pre-criadero.40.
  if (select status from accounting_entries where source = 'transferencia' and source_id = t) <> 'listo' then raise exception 'FALLO caso 1: diario no listo'; end if;
  if (select string_agg(account_code || ' ' || cost_center_code || ' ' || debit || '/' || credit, '; ' order by line_no)
        from accounting_entry_lines l join accounting_entries e on e.id = l.entry_id where e.source = 'transferencia' and e.source_id = t)
     <> '1.2.03.01.002 1.45.002.2612.20 2500.00/0.00; 1.2.03.01.003 1.45.501.2612.40 0.00/2500.00' then
    raise exception 'FALLO caso 1: líneas del diario (%)', (select string_agg(account_code || ' ' || cost_center_code || ' ' || debit || '/' || credit, '; ' order by line_no)
        from accounting_entry_lines l join accounting_entries e on e.id = l.entry_id where e.source = 'transferencia' and e.source_id = t); end if;
end $$;
set role authenticated;

-- Caso 3: el pre-criadero transferido ya no recibe insumos (ni por descargo ni directo al libro).
\set ON_ERROR_STOP off
select save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', '2026-12-06',
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'CAL', 'item_name', 'Cal', 'unit', 'saco', 'kind', 'insumo',
                                                'cycle_id', :'c_pc1', 'qty', 1, 'unit_cost', 10))));
insert into cost_movements(company_id, cost_center_id, cost_element_id, date, amount, source_type)
  values (:'company_a', (select id from cost_centers where path = '1.45.501.2612.30'), (select id from cost_elements where company_id = :'company_a' and code = 'INSUM'), '2026-12-06', 10, 'insumo');
-- Ni una segunda transferencia del mismo lote.
select bio_transfer_create(jsonb_build_object('company_id', :'company_a', 'is_final', true, 'date', '2026-12-06',
  'lines', jsonb_build_array(jsonb_build_object('origin_cycle_id', :'c_pc1', 'dest_cycle_id', :'c_p3', 'juveniles', 1000))));
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if exists (select 1 from feed_issue_lines l join cycles y on y.id = l.cycle_id join ponds p on p.id = y.pond_id where p.name = 'PC01' and l.item_code = 'CAL') then
    raise exception 'FALLO caso 3: descargo a pre-criadero cerrado'; end if;
  if (select sum(m.amount) from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path like '1.45.501.2612%') <> 0 then
    raise exception 'FALLO caso 3: costo en pre-criadero cerrado'; end if;
  if (select count(*) from bio_transfers t join farms f on f.id = t.farm_id where f.code = '45') <> 1 then raise exception 'FALLO caso 3: segunda transferencia del lote'; end if;
end $$;
set role authenticated;

-- Caso 2: 1 a 3 con redondeo (1000 / 3 = 333,33 + 333,33 + 333,34).
select (bio_transfer_create(jsonb_build_object('company_id', :'company_a', 'is_final', true, 'date', '2026-12-05',
  'lines', jsonb_build_array(
    jsonb_build_object('origin_cycle_id', :'c_pc2', 'dest_cycle_id', :'c_p3', 'juveniles', 300000),
    jsonb_build_object('origin_cycle_id', :'c_pc2', 'dest_cycle_id', :'c_p4', 'juveniles', 300000),
    jsonb_build_object('origin_cycle_id', :'c_pc2', 'dest_cycle_id', :'c_p5', 'juveniles', 300000)))))->>'id' as t2 \gset
reset role;
select set_config('t.t2', :'t2', false) is not null as ok;
do $$ declare t uuid := current_setting('t.t2')::uuid; begin
  if (select string_agg(cost::text, ',' order by line_no) from bio_transfer_lines where transfer_id = t) <> '333.33,333.33,333.34' then
    raise exception 'FALLO caso 2: reparto (%)', (select string_agg(cost::text, ',' order by line_no) from bio_transfer_lines where transfer_id = t); end if;
  if (select sum(share_pct) from bio_transfer_lines where transfer_id = t) <> 100 then raise exception 'FALLO caso 2: participación no suma 100'; end if;
  if (select sum(m.amount) from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path like '1.45.502.2612%') <> 0 then
    raise exception 'FALLO caso 2: pre-criadero 02 no quedó en 0'; end if;
end $$;
set role authenticated;

-- N a 1: dos pre-criaderos a la piscina 06 en un documento.
select (bio_transfer_create(jsonb_build_object('company_id', :'company_a', 'is_final', true, 'date', '2026-12-05', 'basis', 'libras',
  'lines', jsonb_build_array(
    jsonb_build_object('origin_cycle_id', :'c_pc3', 'dest_cycle_id', :'c_p6', 'juveniles', 400000, 'pounds', 40),
    jsonb_build_object('origin_cycle_id', :'c_pc4', 'dest_cycle_id', :'c_p6', 'juveniles', 350000, 'pounds', 38)))))->>'id' as t3 \gset
reset role;
do $$ begin
  if (select (larvae_stocked, round(stocking_weight_g, 2)) from cycles y join ponds p on p.id = y.pond_id where p.name = 'P06' and p.farm_id = (select id from farms where code = '45'))
     <> (750000, round(78 * 453.59237 / 750000, 2)) then raise exception 'FALLO N a 1: siembra de la piscina 06'; end if;
  if (select sum(m.amount) from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path = '1.45.006.2612.20') <> 800 then
    raise exception 'FALLO N a 1: costo heredado'; end if;
end $$;
set role authenticated;

-- Anular el caso 2: vuelve el pre-criadero, las piscinas quedan sin sembrar y el diario anulado.
select bio_transfer_void(:'t2', 'prueba');
reset role;
do $$ declare t uuid := current_setting('t.t2')::uuid; begin
  if exists (select 1 from cost_movements where source_type = 'transferencia' and source_id = t) then raise exception 'FALLO anular: movimientos'; end if;
  if (select closed_at from cycles y join ponds p on p.id = y.pond_id where p.name = 'PC02') is not null then raise exception 'FALLO anular: pre-criadero sigue cerrado'; end if;
  if (select count(*) from cycles y join ponds p on p.id = y.pond_id where p.name in ('P03', 'P04', 'P05') and p.farm_id = (select id from farms where code = '45') and stocking_date is null) <> 3 then
    raise exception 'FALLO anular: piscinas siguen sembradas'; end if;
  if (select status from accounting_entries where source = 'transferencia' and source_id = t) <> 'anulado' then raise exception 'FALLO anular: diario'; end if;
  if (select sum(m.amount) from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path like '1.45.502.2612%') <> 1000 then
    raise exception 'FALLO anular: costo del pre-criadero'; end if;
end $$;

-- Adendum: transferencia parcial (queda camarón) y vaciado final con mortalidad a dos piscinas.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
insert into ponds(company_id, farm_id, name, hectares, kind) values (:'company_a', :'f12', 'PC05', 0.5, 'precriadero') returning id as pc5 \gset
insert into ponds(company_id, farm_id, name, hectares) values (:'company_a', :'f12', 'P07', 5) returning id as p7 \gset
insert into ponds(company_id, farm_id, name, hectares) values (:'company_a', :'f12', 'P08', 5) returning id as p8 \gset
insert into ponds(company_id, farm_id, name, hectares) values (:'company_a', :'f12', 'P09', 5) returning id as p9 \gset
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'pc5', '2026-12-01') returning id as c_pc5 \gset
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'p7', '2026-12-01') returning id as c_p7 \gset
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'p8', '2026-12-01') returning id as c_p8 \gset
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'p9', '2026-12-01') returning id as c_p9 \gset
update cycles set stocking_date = '2026-12-02', larvae_stocked = 1000000, larvae_cost = 1000 where id = :'c_pc5';
-- Sin decir si es parcial o vaciado final, no se graba.
\set ON_ERROR_STOP off
select bio_transfer_create(jsonb_build_object('company_id', :'company_a', 'date', '2026-12-05',
  'lines', jsonb_build_array(jsonb_build_object('origin_cycle_id', :'c_pc5', 'dest_cycle_id', :'c_p7', 'juveniles', 400000))));
\set ON_ERROR_STOP on
-- Parcial: 400.000 de 1.000.000 disponibles → 40 % del saldo (400); el pre-criadero sigue abierto con 600.
select (bio_transfer_create(jsonb_build_object('company_id', :'company_a', 'is_final', false, 'date', '2026-12-05',
  'lines', jsonb_build_array(jsonb_build_object('origin_cycle_id', :'c_pc5', 'dest_cycle_id', :'c_p7', 'juveniles', 400000)))))->>'id' as t4 \gset
-- Una parcial que se lleva todo lo disponible no se permite (es el vaciado final).
\set ON_ERROR_STOP off
select bio_transfer_create(jsonb_build_object('company_id', :'company_a', 'is_final', false, 'date', '2026-12-06',
  'lines', jsonb_build_array(jsonb_build_object('origin_cycle_id', :'c_pc5', 'dest_cycle_id', :'c_p8', 'juveniles', 600000))));
\set ON_ERROR_STOP on
-- Sigue recibiendo balanceado: 300 más.
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', '2026-12-06',
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'BALPC', 'item_name', 'Balanceado inicial', 'unit', 'saco', 'kind', 'alimento',
                                                'cycle_id', :'c_pc5', 'qty', 10, 'kg', 250, 'unit_cost', 30)))))->>'id' as d5 \gset
select confirm_feed_issue(:'d5', '{"BALPC": 1000}') is not null as ok;
reset role;
do $$ begin
  if (select sum(m.amount) from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path = '1.45.007.2612.20') <> 400 then
    raise exception 'FALLO parcial: la piscina 07 no recibió 400'; end if;
  if (select closed_at from cycles y join ponds p on p.id = y.pond_id where p.name = 'PC05') is not null then raise exception 'FALLO parcial: cerró el pre-criadero'; end if;
  if (select sum(m.amount) from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path like '1.45.505.2612%') <> 900 then
    raise exception 'FALLO parcial: saldo del pre-criadero (esperado 600 + 300)'; end if;
end $$;
set role authenticated;
-- Vaciado final: quedan 600.000 teóricos pero se pescan 365.000 (mortalidad). Se va todo el saldo (900) por juveniles.
select (bio_transfer_create(jsonb_build_object('company_id', :'company_a', 'is_final', true, 'date', '2026-12-06',
  'lines', jsonb_build_array(
    jsonb_build_object('origin_cycle_id', :'c_pc5', 'dest_cycle_id', :'c_p8', 'juveniles', 200000),
    jsonb_build_object('origin_cycle_id', :'c_pc5', 'dest_cycle_id', :'c_p9', 'juveniles', 165000)))))->>'id' as t5 \gset
-- La parcial ya no se puede anular antes que el vaciado.
\set ON_ERROR_STOP off
select bio_transfer_void(:'t4', 'prueba');
\set ON_ERROR_STOP on
reset role;
select set_config('t.t5', :'t5', false) is not null as ok;
select set_config('t.t4', :'t4', false) is not null as ok;
do $$ begin
  if (select string_agg(cost::text, ',' order by line_no) from bio_transfer_lines where transfer_id = current_setting('t.t5')::uuid) <> '493.15,406.85' then
    raise exception 'FALLO vaciado: reparto (%)', (select string_agg(cost::text, ',' order by line_no) from bio_transfer_lines where transfer_id = current_setting('t.t5')::uuid); end if;
  if (select sum(m.amount) from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path like '1.45.505.2612%') <> 0 then
    raise exception 'FALLO vaciado: el pre-criadero no quedó en 0'; end if;
  if (select closed_at from cycles y join ponds p on p.id = y.pond_id where p.name = 'PC05') <> '2026-12-06' then raise exception 'FALLO vaciado: no cerró'; end if;
  if (select status from bio_transfers where id = current_setting('t.t4')::uuid) <> 'confirmada' then raise exception 'FALLO: se anuló la parcial antes que el vaciado'; end if;
end $$;

-- Prorrateo de indirectos por días de corrida: al pre-criadero transferido el 5 le tocan los días 2 a 4 y
-- se pasan solos a la piscina 02; el pre-criadero sigue en 0.
insert into cost_movements(company_id, cost_center_id, cost_element_id, date, amount, source_type, note)
  values (:'company_a', cost_farm_service(:'f12', '901'), (select id from cost_elements where company_id = :'company_a' and code = 'IND'), '2026-12-03', 310, 'traspaso', 'Administración del mes');
insert into allocation_rules(company_id, name, from_center_id, basis, scope_path, target_stage, valid_from)
  values (:'company_a', 'Administración CAM 45', cost_farm_service(:'f12', '901'), 'dias', '1.45', '30', '2026-12-01');
set role authenticated;
select run_allocation(:'company_a', '2026-12-01') is not null as ok;
select run_allocation(:'company_a', '2026-12-01') is not null as ok;
reset role;
do $$ declare t uuid := current_setting('t.t1')::uuid; begin
  if (select sum(m.amount) from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path like '1.45.501.2612%') <> 0 then
    raise exception 'FALLO prorrateo: el pre-criadero no quedó en 0 (%)', (select sum(m.amount) from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path like '1.45.501.2612%'); end if;
  if not exists (select 1 from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path = '1.45.501.2612.30' and m.source_type = 'allocation' and m.amount > 0) then
    raise exception 'FALLO prorrateo: el pre-criadero no absorbió sus días'; end if;
  if (select cost from bio_transfer_lines where transfer_id = t) <= 2500 then raise exception 'FALLO prorrateo: la piscina no recibió el ajuste'; end if;
  if (select total_debit from accounting_entries where source = 'transferencia' and source_id = t) <> (select cost from bio_transfer_lines where transfer_id = t) then
    raise exception 'FALLO prorrateo: diario sin el ajuste'; end if;
  -- Corrido dos veces: el ajuste no se duplica.
  if (select count(*) from cost_movements m join bio_transfer_lines l on l.id = m.source_id where l.transfer_id = t) <> 2 then
    raise exception 'FALLO prorrateo: ajustes duplicados'; end if;
end $$;

\echo 'OK: pre-criaderos y transferencias'
