\set ON_ERROR_STOP on
-- Fases y códigos del ERP (0008). Corre después de costos_test.sql.
reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
-- Raíz = camaronera 12 del ERP: piscinas y corridas toman su código solas.
update cost_centers set erp_code = '1.12' where company_id = :'company_a' and parent_id is null;
-- Una segunda corrida de P2 en el mismo año (después de cerrar la primera).
update cycles set closed_at = '2026-10-20' where pond_id = (select id from ponds where name = 'P2' and company_id = :'company_a');
insert into cycles(company_id, pond_id, stocking_date, larvae_stocked, larvae_cost)
  values (:'company_a', (select id from ponds where name = 'P2' and company_id = :'company_a'), '2026-11-01', 300000, 900);
reset role;
do $$ begin
  if (select erp_code from cost_centers where path = 'EMP.P2') <> '1.12.002' then raise exception 'FALLO: código de piscina %', (select erp_code from cost_centers where path = 'EMP.P2'); end if;
  if (select erp_code from cost_centers where path = 'EMP.P2.C202609') <> '1.12.002.2601' then raise exception 'FALLO: código de corrida 1'; end if;
  if (select erp_code from cost_centers where path = 'EMP.P2.C202611') <> '1.12.002.2602' then raise exception 'FALLO: código de corrida 2'; end if;
  -- P1 está bajo el sector S1 (sin código ERP): no se inventa.
  if (select erp_code from cost_centers where path = 'EMP.G1.S1.P1') is not null then raise exception 'FALLO: P1 no debía tener código'; end if;
  if exists (select 1 from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.cycle_id is not null and m.phase_code is null) then
    raise exception 'FALLO: movimiento de corrida sin fase'; end if;
  if (select m.phase_code from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.path = 'EMP.P2.C202611' and m.source_type = 'stocking') <> '20' then
    raise exception 'FALLO: la larva no quedó en siembra'; end if;
  if exists (select 1 from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.cycle_id is null and m.phase_code is not null) then
    raise exception 'FALLO: fase fuera de una corrida'; end if;
end $$;
\echo 'OK: fases y códigos del ERP'
