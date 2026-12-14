\set ON_ERROR_STOP on
-- 0054: se quita la liquidación de CIF. Sigue a liquidacion_cif_test.sql (camaronera 52 con 120,00 en el 903).
-- Antes de correr 0054 se deja una liquidación aplicada, como la que pudo hacer Freddy.
reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
select id as f52 from farms where company_id = :'company_a' and code = '52' \gset
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select liquidar_cif(:'company_a', jsonb_build_object('date', '2026-12-14', 'farm_id', :'f52')) as lid \gset
reset role;
select set_config('t.lid', :'lid', false) is not null as ok;
\ir ../migrations/0054_quitar_liquidacion_cif.sql
\ir ../migrations/0054_quitar_liquidacion_cif.sql
reset role;
select set_config('t.f52', :'f52', false) is not null as ok;
do $$
declare c903 uuid; cy2 uuid; f52 uuid := current_setting('t.f52')::uuid;
begin
  select c.id into c903 from cost_centers c join cost_centers f on f.farm_id = f52
   where c.path like f.path || '.903.%' and c.path ~ '\.903\.0001\.01$';
  select y.id into cy2 from cycles y join ponds p on p.id = y.pond_id where p.farm_id = f52 and p.name = 'P02';
  if to_regclass('public.liquidaciones_cif') is not null then raise exception 'FALLO: quedó la tabla de liquidaciones'; end if;
  if exists (select 1 from pg_proc where proname in ('liquidar_cif', 'anular_liquidacion_cif', 'accounting_build_liquidacion_cif')) then
    raise exception 'FALLO: quedaron funciones de la liquidación'; end if;
  if exists (select 1 from cost_movements where source_type = 'liquidacion_cif') then raise exception 'FALLO: quedaron movimientos'; end if;
  if exists (select 1 from accounting_entries where source = 'liquidacion_cif') then raise exception 'FALLO: quedó el diario LCI'; end if;
  if (select sum(amount) from cost_movements where cost_center_id = c903) <> 120 then raise exception 'FALLO: el 903 no volvió a 120'; end if;
  if exists (select 1 from corrida_ajustes where cycle_id = cy2 and kind = 'cierre' and status = 'activo' and amount <> 0) then
    raise exception 'FALLO: quedó el cierre de P02'; end if;
  if (select h.cost from harvests h join cycles y on y.id = h.cycle_id join ponds p on p.id = y.pond_id
       where p.farm_id = f52 and p.name = 'P01' and h.voided_at is null) <> 354.10 then raise exception 'FALLO: la final de P01 no volvió a 354,10'; end if;
end $$;
-- cuadre_libro: corridas + indirectos + pre-criaderos + otros = todo el libro; la camaronera 52 tiene 120 en indirectos.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select coalesce(sum(saldo), 0) as libro_total from cuadre_libro(:'company_a', '2026-12-31') \gset
select coalesce(sum(saldo), 0) as ind52 from cuadre_libro(:'company_a', '2026-12-31') where farm_id = :'f52' and kind = 'indirectos' \gset
-- Otra empresa no ve nada.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
select count(*) as otro from cuadre_libro(:'company_a', '2026-12-31') \gset
reset role;
select set_config('t.libro', :'libro_total', false) is not null as a, set_config('t.ind', :'ind52', false) is not null as b,
       set_config('t.otro', :'otro', false) is not null as c, set_config('t.cid', :'company_a', false) is not null as d;
do $$ begin
  if current_setting('t.libro')::numeric <> (select round(sum(amount), 2) from cost_movements where company_id = current_setting('t.cid')::uuid and date <= '2026-12-31') then
    raise exception 'FALLO: cuadre_libro no suma el libro (%)', current_setting('t.libro'); end if;
  if current_setting('t.ind')::numeric <> 120 then raise exception 'FALLO: indirectos de la 52 (%)', current_setting('t.ind'); end if;
  if current_setting('t.otro')::int <> 0 then raise exception 'FALLO: otra empresa ve el libro'; end if;
end $$;
select 'quitar_liquidacion_test OK' as resultado;
