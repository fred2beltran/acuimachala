\set ON_ERROR_STOP on
-- 0051: cuadre de producción con costos (solo lectura). Corre después de cosecha_test.sql (corrida 63 · P01).
reset role;
select y.id as cy from cycles y join ponds p on p.id = y.pond_id join farms f on f.id = p.farm_id
 where f.code = '63' and p.name = 'P01' and exists (select 1 from harvests h where h.cycle_id = y.id and not h.legacy) order by y.created_at limit 1 \gset
select company_id as company_a from cycles where id = :'cy' \gset
select set_config('t.cy', :'cy', false) is not null as ok, set_config('t.ca', :'company_a', false) is not null as ok2;

-- Lo que devuelve la función, como administración de la empresa A.
create temp table cq as select * from cuadre_corridas(array[]::uuid[]) limit 0;
grant all on cq to authenticated;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
insert into cq select * from cuadre_corridas(array(select id from cycles where company_id = :'company_a'));
reset role;

do $$
declare cy uuid := current_setting('t.cy')::uuid; ca uuid := current_setting('t.ca')::uuid; r cq; exp numeric; codes text[];
begin
  if (select count(*) from cq) <> (select count(*) from cycles y join cost_centers k on k.cycle_id = y.id where y.company_id = ca) then
    raise exception 'FALLO: una fila por corrida con centro (% filas)', (select count(*) from cq); end if;
  -- La ecuación del cuadre se cumple en todas las corridas.
  if exists (select 1 from cq where abs(cargado - a_cosechas - mortalidad - cierre - saldo) > 0.01) then
    raise exception 'FALLO: cargado <> cosechas + ajustes + saldo'; end if;
  select * into r from cq where cycle_id = cy;
  -- Cargado = libro de la corrida y sus etapas.
  select sum(m.amount) into exp from cost_movements m join cost_centers c on c.id = m.cost_center_id
    join cost_centers k on k.cycle_id = cy where c.id = k.id or c.path like k.path || '.%';
  if r.cargado <> exp then raise exception 'FALLO: cargado % (esperado %)', r.cargado, exp; end if;
  if (select sum(v::numeric) from jsonb_each_text(r.por_elemento) as t(k, v)) <> round(exp, 2) then raise exception 'FALLO: por elemento no suma el cargado'; end if;
  -- A cosechas = costo de las cosechas vigentes no históricas; líneas por cosecha = su costo.
  if r.a_cosechas <> (select coalesce(sum(cost), 0) from harvests where cycle_id = cy and voided_at is null and not legacy) then
    raise exception 'FALLO: a cosechas %', r.a_cosechas; end if;
  if exists (select 1 from harvests h where h.cycle_id = cy and h.voided_at is null and not h.legacy
              and (r.lineas_cosecha ->> h.id::text)::numeric is distinct from h.cost) then raise exception 'FALLO: líneas por cosecha'; end if;
  if r.mortalidad <> (select coalesce(sum(amount), 0) from corrida_ajustes where cycle_id = cy and kind = 'mortalidad' and status = 'activo') then
    raise exception 'FALLO: mortalidad %', r.mortalidad; end if;
  if r.saldo <> (select coalesce(sum(saldo), 0) from corrida_saldos(cy, null, null, null)) then raise exception 'FALLO: saldo %', r.saldo; end if;
  -- Saldo según diarios = debe − haber en 1.2.03.01.001 con los centros de la corrida (sin anulados).
  select array_agg(coalesce(c.erp_code, c.path)) into codes from cost_centers c join cost_centers k on k.cycle_id = cy where c.id = k.id or c.path like k.path || '.%';
  select coalesce(sum(l.debit - l.credit), 0) into exp from accounting_entry_lines l join accounting_entries e on e.id = l.entry_id
   where e.status <> 'anulado' and l.account_code = '1.2.03.01.001' and l.cost_center_code = any(codes);
  if r.diario_saldo <> exp then raise exception 'FALLO: saldo de diarios % (esperado %)', r.diario_saldo, exp; end if;
  if exp = 0 then raise exception 'FALLO: la prueba necesita diarios de cosecha en la corrida'; end if;
end $$;

-- Con cuentas para los productos de la corrida y los diarios rearmados, los descargos también suman al debe.
insert into product_accounts(company_id, product_code, movement, debit_account, debit_name, credit_account, credit_name)
select distinct :'company_a'::uuid, l.item_code, 'todos', '1.2.03.01.001', 'ANIMALES VIVOS EN CRECIMIENTO', '1.1.03.01.001', 'INV. MATERIALES DIRECTOS'
  from feed_issue_lines l where l.cycle_id = :'cy'
on conflict do nothing;
select accounting_rebuild(:'company_a', '2026-01-01', '2026-12-31') >= 0 as ok;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select diario_saldo as d2, saldo as s2, cargado as c2 from cuadre_corridas(array[:'cy'::uuid]) \gset
reset role;
select set_config('t.d2', :'d2', false) is not null as ok, set_config('t.s2', :'s2', false) is not null as ok2;
do $$ declare cy uuid := current_setting('t.cy')::uuid; larva numeric; begin
  -- Solo falta la larva (en la prueba se puso a mano, sin siembra del ERP): libro − diarios = costo de larva.
  select coalesce(sum(m.amount), 0) into larva from cost_movements m join cost_elements e on e.id = m.cost_element_id
    join cost_centers c on c.id = m.cost_center_id join cost_centers k on k.cycle_id = cy
   where e.code = 'LARVA' and (c.id = k.id or c.path like k.path || '.%');
  if current_setting('t.s2')::numeric - current_setting('t.d2')::numeric <> larva then
    raise exception 'FALLO: con cuentas, libro − diarios % (esperado la larva %)', current_setting('t.s2')::numeric - current_setting('t.d2')::numeric, larva; end if;
end $$;

-- Otra empresa o un usuario de campo: nada.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
select count(*) as otra from cuadre_corridas(array[:'cy'::uuid]) \gset
reset role;
select set_config('t.otra', :'otra', false) is not null as ok;
do $$ begin
  if current_setting('t.otra')::int <> 0 then raise exception 'FALLO: otra empresa ve el cuadre'; end if;
end $$;
drop table cq;
select 'cuadre_test OK' as resultado;
