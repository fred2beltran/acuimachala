\set ON_ERROR_STOP on
-- Recodificación de lo que ya existe (0033). Base con migraciones hasta 0032 y datos con la codificación anterior.
alter table public.feedings disable trigger feedings_only_from_issue;
insert into auth.users values ('00000000-0000-0000-0000-00000000000a', 'a@test') on conflict do nothing;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select public.create_company('Vieja') as co \gset
insert into farms(company_id, code, name) values (:'co', '5', 'Camaronera 5') returning id as f5 \gset
insert into farms(company_id, code, name) values (:'co', '120', 'Camaronera 120') returning id as f120 \gset
insert into ponds(company_id, farm_id, name, hectares) values (:'co', :'f5', 'P1', 5) returning id as p1 \gset
insert into ponds(company_id, farm_id, name, hectares) values (:'co', :'f5', 'P2', 5) returning id as p2 \gset
insert into ponds(company_id, farm_id, name, hectares) values (:'co', :'f5', 'Piscina 2', 5) returning id as p2b \gset
insert into ponds(company_id, farm_id, name, hectares) values (:'co', :'f120', 'P7', 5) returning id as p7 \gset
insert into cycles(company_id, pond_id, stocking_date, larvae_stocked, larvae_cost, closed_at) values (:'co', :'p1', '2026-01-10', 100000, 100, '2026-04-01');
insert into cycles(company_id, pond_id, stocking_date, larvae_stocked, larvae_cost) values (:'co', :'p1', '2026-05-03', 100000, 100) returning id as c1 \gset
insert into cycles(company_id, pond_id, stocking_date, larvae_stocked, larvae_cost, closed_at) values (:'co', :'p2', '2026-03-01', 100000, 100, '2026-03-02');
insert into cycles(company_id, pond_id, stocking_date, larvae_stocked, larvae_cost) values (:'co', :'p2', '2026-03-20', 100000, 100);
insert into feedings(company_id, cycle_id, phase_code, date, kg, cost) values (:'co', :'c1', '10', '2026-05-04', 10, 77);
reset role;
do $$ begin
  if not exists (select 1 from cost_centers where path = '1.5.001.2602') then raise exception 'PREPARACIÓN: se esperaba la codificación vieja 1.5.001.2602 (hay %)', (select string_agg(path, ', ') from cost_centers where cycle_id is not null); end if;
end $$;
