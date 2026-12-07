-- 0035: centros de costos indirectos (CIF / prorrateo) de cada camaronera, creados solos al crearla.
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0034. Se puede repetir.
--
-- Regla de Freddy (2026-12-07): al crear la camaronera 12 se crean
--   1.12.901  1.12.901.0001  1.12.901.0001.01   CAM 12. ADMINISTRACION
--   1.12.902  1.12.902.0001  1.12.902.0001.01   CAM 12. MANTENIMIENTO
--   1.12.903  1.12.903.0001  1.12.903.0001.01   CAM 12. BOMBEO Y CANALES
--   1.12.904  1.12.904.0001  1.12.904.0001.01   CAM 12. LABORATORIO Y CALIDAD
--   1.12.905  1.12.905.0001  1.12.905.0001.01   CAM 12. SEGURIDAD Y SERVICIOS
-- El costo se carga en el último nivel (.0001.01) y de ahí se prorratea a las corridas activas.
-- Las camaroneras que ya existen reciben la misma estructura: lo que estaba en 1.12.901 (costos, prorrateos y
-- reglas de prorrateo) pasa a 1.12.901.0001.01.
-- El pre-criadero (1.12.501) se crea al crear la piscina de tipo pre-criadero, y su corrida y etapas al iniciar
-- la corrida (0034), como en las piscinas.

create or replace function public.cost_service_name(scode text) returns text
language sql immutable as $$
  select case scode when '901' then 'ADMINISTRACION' when '902' then 'MANTENIMIENTO' when '903' then 'BOMBEO Y CANALES'
                    when '904' then 'LABORATORIO Y CALIDAD' else 'SEGURIDAD Y SERVICIOS' end
$$;

-- Crea (o pone al día) 1.NN.9xx > .0001 > .01 y devuelve el último nivel, donde se carga el costo.
create or replace function public.cost_ensure_farm_service(fid uuid, scode text) returns uuid
language plpgsql security definer set search_path = public as $$
declare f record; farm_node uuid; nm text; k text; l3 uuid; l4 uuid; l5 uuid;
begin
  select * into f from public.farms where id = fid;
  if f.id is null then raise exception 'Camaronera no encontrada'; end if;
  farm_node := public.cost_ensure_farm(fid);
  nm := 'CAM ' || f.code || '. ' || public.cost_service_name(scode);
  k := case scode when '901' then 'administrativo' else 'servicio' end;
  select id into l3 from public.cost_centers where parent_id = farm_node and code = scode;
  if l3 is null then
    insert into public.cost_centers(company_id, parent_id, code, name, kind) values (f.company_id, farm_node, scode, nm, k) returning id into l3;
  end if;
  select id into l4 from public.cost_centers where parent_id = l3 and code = '0001';
  if l4 is null then
    insert into public.cost_centers(company_id, parent_id, code, name, kind) values (f.company_id, l3, '0001', nm, k) returning id into l4;
  end if;
  select id into l5 from public.cost_centers where parent_id = l4 and code = '01';
  if l5 is null then
    insert into public.cost_centers(company_id, parent_id, code, name, kind) values (f.company_id, l4, '01', nm, k) returning id into l5;
  end if;
  update public.cost_centers set name = nm, erp_code = path where id in (l3, l4, l5) and (name, erp_code) is distinct from (nm, path);
  return l5;
end $$;

-- Centro de servicio de la camaronera donde se carga un costo indirecto: el último nivel (.0001.01).
-- Sin regla propia, se reparte entre las corridas activas de la camaronera por hectáreas-día.
create or replace function public.cost_farm_service(fid uuid, scode text) returns uuid
language plpgsql security definer set search_path = public as $$
declare f record; farm_path text; node uuid;
begin
  select * into f from public.farms where id = fid;
  if f.id is null then raise exception 'Camaronera no encontrada'; end if;
  node := public.cost_ensure_farm_service(fid, scode);
  select path into farm_path from public.cost_centers where farm_id = fid;
  if not exists (select 1 from public.allocation_rules where from_center_id = node) then
    insert into public.allocation_rules(company_id, name, from_center_id, basis, scope_path, target_stage, step_order, valid_from)
    values (f.company_id, 'Costos de todos los ciclos · ' || f.name || ' ' || scode, node, 'hectareas_dia', farm_path, '30', 100, date '2000-01-01');
  end if;
  return node;
end $$;

-- Las cinco de una camaronera (no la «Camaronera por asignar», 00).
create or replace function public.cost_ensure_farm_services(fid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare s text; f record;
begin
  select * into f from public.farms where id = fid;
  if f.id is null or f.code = '00' then return; end if;
  if auth.uid() is not null and not public.is_admin(f.company_id) then
    raise exception 'Solo la administración crea centros de costo' using errcode = '42501';
  end if;
  foreach s in array array['901', '902', '903', '904', '905'] loop perform public.cost_farm_service(fid, s); end loop;
end $$;
revoke all on function public.cost_ensure_farm_services(uuid) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke execute on function public.cost_ensure_farm_services(uuid) from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then grant execute on function public.cost_ensure_farm_services(uuid) to authenticated; end if;
end $$;

-- Al crear la camaronera se crean sus indirectos; al cambiar su número, sus nombres lo siguen.
create or replace function public.cost_on_farm() returns trigger
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  if tg_op = 'INSERT' then
    perform public.cost_ensure_farm(new.id);
    perform public.cost_ensure_farm_services(new.id);
    return null;
  end if;
  update public.cost_centers set code = new.code, name = new.name where farm_id = new.id;
  if new.code is distinct from old.code then
    for r in select id from public.ponds where farm_id = new.id loop perform public.cost_ensure_pond(r.id); end loop;
    for r in select y.id from public.cycles y join public.ponds p on p.id = y.pond_id where p.farm_id = new.id loop
      perform public.cost_ensure_cycle(r.id);
    end loop;
    for r in select c.code from public.cost_centers c join public.cost_centers f on f.id = c.parent_id
              where f.farm_id = new.id and c.code in ('901', '902', '903', '904', '905') loop
      perform public.cost_ensure_farm_service(new.id, r.code);
    end loop;
  end if;
  return null;
end $$;

-- Camaroneras que ya existen: estructura nueva y lo que estaba en 1.NN.9xx pasa a 1.NN.9xx.0001.01.
do $$ declare f record; s text; l3 uuid; l5 uuid; begin
  perform set_config('acuimachala.restructure', '1', true);
  alter table public.cost_movements disable trigger cost_movements_guard;
  for f in select id, code from public.farms where code <> '00' loop
    foreach s in array array['901', '902', '903', '904', '905'] loop
      select c.id into l3 from public.cost_centers c join public.cost_centers p on p.id = c.parent_id where p.farm_id = f.id and c.code = s;
      l5 := public.cost_ensure_farm_service(f.id, s);
      if l3 is not null then
        update public.cost_movements set cost_center_id = l5 where cost_center_id = l3;
        update public.allocation_rules set from_center_id = l5 where from_center_id = l3;
        update public.allocation_rules r set fixed_shares = fixed_shares - l3::text || jsonb_build_object(l5::text, fixed_shares->l3::text)
         where basis = 'fijo' and fixed_shares ? l3::text;
      end if;
      perform public.cost_farm_service(f.id, s);
    end loop;
  end loop;
  alter table public.cost_movements enable trigger cost_movements_guard;
  perform set_config('acuimachala.restructure', '', true);
end $$;

-- Diarios no exportados: se vuelven a armar con los centros nuevos.
do $$ declare r record; begin
  for r in select e.source, e.source_id from public.accounting_entries e where e.exported_at is null and e.status <> 'anulado' loop
    if r.source = 'descargo' then perform public.accounting_build_descargo(r.source_id);
    elsif r.source = 'siembra' then perform public.accounting_build_siembra(r.source_id);
    elsif r.source = 'transferencia' then perform public.accounting_build_transfer(r.source_id); end if;
  end loop;
end $$;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0035', 'indirectos_camaronera') on conflict (version) do nothing;
