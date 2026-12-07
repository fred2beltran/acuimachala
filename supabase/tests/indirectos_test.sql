\set ON_ERROR_STOP on
-- Indirectos 901 a 905 de cada camaronera (0035).
reset role;
select id as company_a from companies where name = 'Camaronera A' \gset
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
insert into farms(company_id, code, name) values (:'company_a', '46', 'Camaronera 46') on conflict (company_id, code) do update set name = excluded.name returning id as f46 \gset
reset role;
do $$ begin
  if (select string_agg(path || ' ' || name, ',' order by path) from cost_centers where path like '1.46.9%') <>
     '1.46.901 CAM 46. ADMINISTRACION,1.46.901.0001 CAM 46. ADMINISTRACION,1.46.901.0001.01 CAM 46. ADMINISTRACION,'
     '1.46.902 CAM 46. MANTENIMIENTO,1.46.902.0001 CAM 46. MANTENIMIENTO,1.46.902.0001.01 CAM 46. MANTENIMIENTO,'
     '1.46.903 CAM 46. BOMBEO Y CANALES,1.46.903.0001 CAM 46. BOMBEO Y CANALES,1.46.903.0001.01 CAM 46. BOMBEO Y CANALES,'
     '1.46.904 CAM 46. LABORATORIO Y CALIDAD,1.46.904.0001 CAM 46. LABORATORIO Y CALIDAD,1.46.904.0001.01 CAM 46. LABORATORIO Y CALIDAD,'
     '1.46.905 CAM 46. SEGURIDAD Y SERVICIOS,1.46.905.0001 CAM 46. SEGURIDAD Y SERVICIOS,1.46.905.0001.01 CAM 46. SEGURIDAD Y SERVICIOS' then
    raise exception 'FALLO: indirectos de la camaronera nueva (%)', (select string_agg(path || ' ' || name, ',' order by path) from cost_centers where path like '1.46.9%'); end if;
  if exists (select 1 from cost_centers where path like '1.46.9%' and erp_code is distinct from path) then raise exception 'FALLO: código ERP de los indirectos'; end if;
  if (select count(*) from allocation_rules r join cost_centers c on c.id = r.from_center_id where c.path like '1.46.9%.0001.01') <> 5 then
    raise exception 'FALLO: reglas de prorrateo de los indirectos'; end if;
  -- En las camaroneras que ya existían, nada quedó cargado en el nivel 3.
  if exists (select 1 from cost_movements m join cost_centers c on c.id = m.cost_center_id where c.code ~ '^90[1-5]$') then
    raise exception 'FALLO: costos en 1.NN.9xx (deben ir en .0001.01)'; end if;
  if exists (select 1 from allocation_rules r join cost_centers c on c.id = r.from_center_id where c.code ~ '^90[1-5]$') then
    raise exception 'FALLO: reglas sobre 1.NN.9xx'; end if;
end $$;
\echo 'OK: indirectos de la camaronera'
