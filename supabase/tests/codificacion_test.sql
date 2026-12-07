\set ON_ERROR_STOP on
-- Codificación automática de centros de costo (0033). Corre al final, con los bloqueos de 0028 activos.

reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);

-- Camaronera: 2 dígitos.
\set ON_ERROR_STOP off
insert into farms(company_id, code, name) values (:'company_a', '8', 'Camaronera 8');
insert into farms(company_id, code, name) values (:'company_a', '800', 'Camaronera 800');
\set ON_ERROR_STOP on
insert into farms(company_id, code, name) values (:'company_a', '80', 'Camaronera 80') returning id as farm80 \gset

-- Piscina: número del nombre (P02 → 002) o el indicado; no se repite en la camaronera.
insert into ponds(company_id, farm_id, name, hectares) values (:'company_a', :'farm80', 'P02', 5) returning id as p02 \gset
insert into ponds(company_id, farm_id, name, hectares, number) values (:'company_a', :'farm80', 'La grande', 7, 15) returning id as p15 \gset
insert into ponds(company_id, farm_id, name, hectares) values (:'company_a', :'farm80', 'Sin número', 3) returning id as p16 \gset
\set ON_ERROR_STOP off
insert into ponds(company_id, farm_id, name, hectares, number) values (:'company_a', :'farm80', 'Otra', 3, 2);
\set ON_ERROR_STOP on

-- Corrida: empieza en la preparación, código AAMM de la fecha de inicio y sus 6 etapas.
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'p02', '2026-12-07') returning id as cy \gset
reset role;
do $$ begin
  if (select number from ponds where name = 'P02') <> 2 or (select number from ponds where name = 'La grande') <> 15
     or (select number from ponds where name = 'Sin número') <> 16 then raise exception 'FALLO: números de piscina'; end if;
  if exists (select 1 from farms where code in ('8', '800')) then raise exception 'FALLO: camaronera sin 2 dígitos'; end if;
  if exists (select 1 from ponds where name = 'Otra') then raise exception 'FALLO: número de piscina repetido'; end if;
  if not exists (select 1 from cost_centers where path = '1.80' and erp_code = '1.80' and name = 'Camaronera 80') then raise exception 'FALLO: 1.80'; end if;
  if not exists (select 1 from cost_centers where path = '1.80.002' and name = 'CAM 80. PISCINA 02') then raise exception 'FALLO: 1.80.002'; end if;
  if not exists (select 1 from cost_centers where path = '1.80.015' and name = 'CAM 80. PISCINA 15') then raise exception 'FALLO: 1.80.015'; end if;
  if not exists (select 1 from cost_centers where path = '1.80.002.2612' and erp_code = path and name = 'CAM 80. PISCINA 02. CORRIDA 07-12-2026') then
    raise exception 'FALLO: corrida 1.80.002.2612 (hay %)', (select string_agg(path || ' ' || name, '; ') from cost_centers where path like '1.80.002.%'); end if;
  if (select string_agg(code || ' ' || name, ',' order by code) from cost_centers where path like '1.80.002.2612.%' and kind = 'etapa' and erp_code = path) <>
     '10 CAM 80. PISCINA 02. PREPARACION,20 CAM 80. PISCINA 02. SIEMBRA / RECEPCION,30 CAM 80. PISCINA 02. ENGORDE,40 CAM 80. PISCINA 02. COSECHA,50 CAM 80. PISCINA 02. CIERRE DE CORRIDA,90 CAM 80. PISCINA 02. AJUSTES AUTORIZADOS' then
    raise exception 'FALLO: etapas'; end if;
  if exists (select 1 from cost_centers where pond_id = (select id from ponds where name = 'P02') and kind = 'preparacion') then
    raise exception 'FALLO: ya no se crea el centro PREP'; end if;
end $$;
set role authenticated;

-- La fecha de inicio no cambia.
\set ON_ERROR_STOP off
update cycles set start_date = '2026-12-01' where id = :'cy';
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if not exists (select 1 from cycles c join ponds p on p.id = c.pond_id where p.name = 'P02' and c.start_date = '2026-12-07') then
    raise exception 'FALLO: cambió la fecha de inicio'; end if;
end $$;
set role authenticated;

-- Anular: sin costos se puede y se borran sus códigos.
select cycle_void(:'cy');
reset role;
do $$ begin
  if exists (select 1 from cost_centers where path like '1.80.002.2612%') then raise exception 'FALLO: quedaron códigos de la corrida anulada'; end if;
  if exists (select 1 from cycles c join ponds p on p.id = c.pond_id where p.name = 'P02') then raise exception 'FALLO: la corrida no se anuló'; end if;
end $$;
set role authenticated;

-- Otra vez: insumo antes de sembrar va a 10 aunque se pida 30; alimento sin sembrar no se puede.
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'p02', '2026-12-07') returning id as cy \gset
select id as wh from warehouses where company_id = :'company_a' limit 1 \gset
select (save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', '2026-12-07',
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'CAL', 'item_name', 'Cal', 'unit', 'saco', 'kind', 'insumo', 'cycle_id', :'cy',
                                                'phase_code', '30', 'qty', 2, 'unit_cost', 10)))))->>'id' as issue \gset
\set ON_ERROR_STOP off
select save_feed_issue(jsonb_build_object('company_id', :'company_a', 'warehouse_id', :'wh', 'date', '2026-12-07',
  'lines', jsonb_build_array(jsonb_build_object('item_code', 'BAL', 'item_name', 'Balanceado', 'unit', 'saco', 'kind', 'alimento', 'cycle_id', :'cy',
                                                'qty', 1, 'kg', 25, 'unit_cost', 30))));
\set ON_ERROR_STOP on
select confirm_feed_issue(:'issue', '{"CAL": 100}');
reset role;
do $$ begin
  if (select phase_code from feed_issue_lines where item_code = 'CAL' and cycle_id in (select c.id from cycles c join ponds p on p.id = c.pond_id where p.name = 'P02')) <> '10' then raise exception 'FALLO: insumo antes de sembrar a 10'; end if;
  if not exists (select 1 from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path = '1.80.002.2612.10' and m.amount = 20) then
    raise exception 'FALLO: costo del insumo en 1.80.002.2612.10'; end if;
  if exists (select 1 from feed_issue_lines where item_code = 'BAL') then raise exception 'FALLO: alimento en piscina sin sembrar'; end if;
end $$;
set role authenticated;

-- Con costos ya no se anula, ni cambia el número de la piscina.
\set ON_ERROR_STOP off
select cycle_void(:'cy');
update ponds set number = 3 where id = :'p02';
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if not exists (select 1 from cost_centers where path = '1.80.002.2612') then raise exception 'FALLO: se anuló una corrida con costos'; end if;
  if (select number from ponds where name = 'P02') <> 2 then raise exception 'FALLO: cambió el número de una piscina con costos'; end if;
end $$;
set role authenticated;

-- Siembra en la misma corrida: larva a 20; dos corridas en el mismo mes no.
update cycles set stocking_date = '2026-12-20', larvae_stocked = 300000, larvae_cost = 900 where id = :'cy';
update cycles set closed_at = '2026-12-28' where id = :'cy';
\set ON_ERROR_STOP off
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'p02', '2026-12-29');
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if not exists (select 1 from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path = '1.80.002.2612.20' and m.amount = 900) then
    raise exception 'FALLO: larva en 20'; end if;
  if (select count(*) from cycles c join ponds p on p.id = c.pond_id where p.name = 'P02') <> 1 then raise exception 'FALLO: dos corridas en el mismo mes'; end if;
end $$;

-- 20 Siembra solo la larva.
\set ON_ERROR_STOP off
insert into cost_movements(company_id, cost_center_id, cost_element_id, date, amount, source_type)
  values (:'company_a', (select id from cost_centers where path = '1.80.002.2612.20'), (select id from cost_elements where company_id = :'company_a' and code = 'INSUM'), '2026-12-21', 5, 'insumo');
\set ON_ERROR_STOP on
do $$ begin
  if exists (select 1 from cost_movements where amount = 5 and source_type = 'insumo') then raise exception 'FALLO: insumo en 20 Siembra'; end if;
  if exists (select 1 from cost_coding_issues((select id from companies where name = 'Camaronera A'))) then
    raise exception 'FALLO: avisos inesperados: %', (select string_agg(detail, ' | ') from cost_coding_issues((select id from companies where name = 'Camaronera A'))); end if;
end $$;

\echo 'OK: codificación de centros de costo'
