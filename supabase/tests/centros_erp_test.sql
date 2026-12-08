\set ON_ERROR_STOP on
-- Bitácora de centros de costo para el ERP (0041).

reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
update memberships set cedula = '1712514080' where company_id = :'company_a' and user_id = '00000000-0000-0000-0000-00000000000a';
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);

insert into farms(company_id, code, name) values (:'company_a', '70', 'Camaronera Setenta') returning id as farm70 \gset
insert into ponds(company_id, farm_id, name, hectares) values (:'company_a', :'farm70', 'P01', 5) returning id as p01 \gset
insert into ponds(company_id, farm_id, name, hectares, kind) values (:'company_a', :'farm70', 'PC01', 1, 'precriadero') returning id as pc01 \gset
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'p01', '2026-12-08') returning id as cy \gset

-- Lo que el administrador ve como pendiente (y lo que la app enviaría).
select count(*) > 0 as pend from erp_cc_pending(:'company_a') where code like '1.70.%' \gset

reset role;
do $$
declare got text;
begin
  select string_agg(code || '|' || parent_code || '|' || level || '|' || movement || '|' || coalesce(start_date::text, '-') || '|' || coalesce(created_cedula, '-'), E'\n' order by code)
    into got from erp_cost_center_sync where code like '1.70.%' and code not like '1.70.90%';
  if got <> concat_ws(E'\n',
       '1.70.|1.|2|0|-|1712514080',
       '1.70.001.|1.70.|3|0|-|1712514080',
       '1.70.001.2612.|1.70.001.|4|0|2026-12-08|1712514080',
       '1.70.001.2612.10|1.70.001.2612.|5|1|2026-12-08|1712514080',
       '1.70.001.2612.20|1.70.001.2612.|5|1|2026-12-08|1712514080',
       '1.70.001.2612.30|1.70.001.2612.|5|1|2026-12-08|1712514080',
       '1.70.001.2612.40|1.70.001.2612.|5|1|2026-12-08|1712514080',
       '1.70.001.2612.50|1.70.001.2612.|5|1|2026-12-08|1712514080',
       '1.70.001.2612.90|1.70.001.2612.|5|1|2026-12-08|1712514080',
       '1.70.501.|1.70.|3|0|-|1712514080') then
    raise exception 'FALLO: filas para el ERP:%', E'\n' || got;
  end if;
  if (select name from erp_cost_center_sync where code = '1.70.') <> 'CAMARONERA SETENTA' then raise exception 'FALLO: nombre en mayúsculas'; end if;
  if (select count(*) from erp_cost_center_sync where code like '1.70.90%' and status = 'pendiente') <> 15 then raise exception 'FALLO: indirectos 901-905'; end if;
  if exists (select 1 from erp_cost_center_sync where code like '1.00%' or code = '1.' ) then raise exception 'FALLO: por asignar o raíz en la bitácora'; end if;
end $$;
\if :pend
\else
  \echo 'FALLO: erp_cc_pending vacío'
  select 1/0;
\endif

-- Respuesta del ERP.
set role authenticated;
select erp_cc_result(:'company_a', '[{"codigo":"1.70.","estado":"enviado","mensaje":"Creado en el ERP","orden":45},
  {"codigo":"1.70.001.","estado":"existia","mensaje":"Ya estaba en el ERP","orden":null},
  {"codigo":"1.70.501.","estado":"se_crearia","mensaje":"vista previa: no se guarda","orden":46}]'::jsonb) as n \gset
reset role;
do $$ begin
  if (select status || erp_order || (sent_at is not null) from erp_cost_center_sync where code = '1.70.') <> 'enviado45true' then raise exception 'FALLO: enviado'; end if;
  if (select status from erp_cost_center_sync where code = '1.70.001.') <> 'existia' then raise exception 'FALLO: existia'; end if;
  if (select status from erp_cost_center_sync where code = '1.70.501.') <> 'pendiente' then raise exception 'FALLO: la vista previa no cambia el estado'; end if;
end $$;

-- Ya enviado: un cambio de nombre en la app no se manda (el ERP no se modifica).
update farms set name = 'Otro nombre' where id = :'farm70';
do $$ begin
  if (select name from erp_cost_center_sync where code = '1.70.') <> 'CAMARONERA SETENTA' then raise exception 'FALLO: cambió lo ya enviado'; end if;
end $$;

-- Error de conexión: quedan en error para reintentar.
set role authenticated;
select erp_cc_failed(:'company_a', 'El agente no respondió a tiempo');
reset role;
do $$ begin
  if (select status || attempts from erp_cost_center_sync where code = '1.70.501.') <> 'error1' then raise exception 'FALLO: error de conexión'; end if;
  if (select status from erp_cost_center_sync where code = '1.70.') <> 'enviado' then raise exception 'FALLO: el error tocó lo enviado'; end if;
end $$;

-- Corrida anulada antes de enviarse: sus filas quedan anuladas; si vuelve en el mismo mes, vuelven a pendiente.
set role authenticated;
select cycle_void(:'cy');
reset role;
do $$ begin
  if (select count(*) from erp_cost_center_sync where code like '1.70.001.2612%' and status = 'anulado' and cost_center_id is null) <> 7 then
    raise exception 'FALLO: anulación (%)', (select string_agg(code || ' ' || status, ', ') from erp_cost_center_sync where code like '1.70.001.2612%'); end if;
end $$;
set role authenticated;
insert into cycles(company_id, pond_id, start_date) values (:'company_a', :'p01', '2026-12-10');
reset role;
do $$ begin
  if (select count(*) from erp_cost_center_sync where code like '1.70.001.2612%' and status = 'pendiente' and cost_center_id is not null
        and start_date = '2026-12-10') <> 7 then raise exception 'FALLO: corrida rehecha'; end if;
end $$;

-- Otra empresa no ve ni marca la bitácora de A.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
select count(*) as visto from erp_cost_center_sync where company_id = :'company_a' \gset
select count(*) as visto2 from erp_cc_pending(:'company_a') \gset
\set ON_ERROR_STOP off
select erp_cc_result(:'company_a', '[]'::jsonb);
\set ON_ERROR_STOP on
reset role;
select (:visto + :visto2) = 0 as aislado \gset
\if :aislado
\else
  \echo 'FALLO: otra empresa ve la bitácora'
  select 1/0;
\endif
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
\echo 'OK: centros de costo para el ERP'
