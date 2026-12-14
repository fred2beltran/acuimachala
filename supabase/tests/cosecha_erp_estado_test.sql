\set ON_ERROR_STOP on
-- 0050: una cosecha que no entró a la bitácora del ERP (registrada antes de 0049) se pone desde la corrida.
-- Corre después de cosecha_erp_test.sql.

reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
insert into farms(company_id, code, name) values (:'company_a', '65', 'Camaronera 65') returning id as f65 \gset
insert into ponds(company_id, farm_id, name, hectares) values (:'company_a', :'f65', 'P07', 5) returning id as p7 \gset
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'p7', '2026-10-01') returning id as cy \gset
update cycles set stocking_date = '2026-10-05', larvae_stocked = 500000, larvae_cost = 2000 where id = :'cy';
insert into harvests(company_id, cycle_id, date, pounds, avg_weight_g, harvest_type, presentation)
  values (:'company_a', :'cy', '2026-12-10', 7000, 20, 'final', 'entero') returning id as h7 \gset

-- Como si se hubiera registrado antes de 0049: sin fila en la bitácora.
reset role;
delete from erp_inventory_sync where harvest_id = :'h7';

-- Campo no puede ponerla.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000c', false);
\set ON_ERROR_STOP off
select erp_inv_harvest_enqueue(:'h7');
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if exists (select 1 from erp_inventory_sync where harvest_id = (select id from harvests where pounds = 7000 and date = '2026-12-10')) then
    raise exception 'FALLO: campo puso la cosecha en la bitácora'; end if;
end $$;

-- La administración sí; dos veces da la misma fila.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select erp_inv_harvest_enqueue(:'h7') as s7 \gset
select erp_inv_harvest_enqueue(:'h7') = :'s7'::uuid as misma \gset
reset role;
select set_config('t.h7', :'h7', false) is not null as ok, set_config('t.misma', :'misma', false) is not null as ok2;
do $$
declare h harvests;
begin
  select * into h from harvests where id = current_setting('t.h7')::uuid;
  if current_setting('t.misma') <> 't' then raise exception 'FALLO: segunda llamada dio otra fila'; end if;
  if (select status || '|' || source || '|' || reference from erp_inventory_sync where harvest_id = h.id)
     <> 'pendiente|cosecha|ACUIMACHALA ' || harvest_label(h.doc_number) then raise exception 'FALLO: fila de la bitácora'; end if;
end $$;

-- Anulada: no se pone.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
update harvests set voided_at = now(), void_reason = 'prueba' where id = :'h7';
\set ON_ERROR_STOP off
select erp_inv_harvest_enqueue(:'h7');
\set ON_ERROR_STOP on
reset role;
do $$ begin
  if (select status from erp_inventory_sync where harvest_id = current_setting('t.h7')::uuid) <> 'anulado' then
    raise exception 'FALLO: anulada sigue pendiente'; end if;
end $$;
select 'cosecha_erp_estado_test OK' as resultado;
