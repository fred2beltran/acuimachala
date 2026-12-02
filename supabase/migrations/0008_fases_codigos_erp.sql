-- Fases de la corrida y códigos de centros de costos del ERP.
-- La estructura de centros del ERP de la empresa es:
--   1 (camaroneras) > 1.12 (camaronera) > 1.12.001 (piscina) > 1.12.001.2601 (corrida 01-2026)
--   > 1.12.001.2601.10 … .90 (fases), y 1.12.901 … 905 (administración y servicios).
-- La app sigue acumulando el costo en la corrida; la fase es un dato de cada movimiento
-- y el asiento usa el código "corrida.fase". No borra ni cambia datos existentes.

-- 1. Fases (catálogo por empresa) ---------------------------------------------------
create table public.cost_phases (
  company_id uuid not null references public.companies(id) on delete cascade,
  code       text not null check (code ~ '^[0-9A-Z]{1,6}$'),
  name       text not null,
  sort_order int  not null default 100,
  primary key (company_id, code)
);

create or replace function public.cost_seed_phases(cid uuid) returns void
language sql security definer set search_path = public as $$
  insert into public.cost_phases(company_id, code, name, sort_order) values
    (cid, '10', 'Preparación', 10), (cid, '20', 'Siembra', 20), (cid, '30', 'Engorde', 30),
    (cid, '40', 'Cosecha', 40), (cid, '50', 'Cierre de corrida', 50), (cid, '90', 'Ajustes autorizados', 90)
  on conflict do nothing;
$$;
select public.cost_seed_phases(id) from public.companies;

create or replace function public.cost_on_company_phases() returns trigger
language plpgsql security definer set search_path = public as $$
begin perform public.cost_seed_phases(new.id); return null; end $$;
create trigger companies_cost_phases after insert on public.companies
  for each row execute function public.cost_on_company_phases();

-- 2. Fase en cada movimiento --------------------------------------------------------
alter table public.cost_movements add column phase_code text;
alter table public.cost_movements add constraint cost_movements_phase_fk
  foreign key (company_id, phase_code) references public.cost_phases(company_id, code);

-- Fase por defecto en las corridas: siembra para la larva, preparación para lo que viene
-- del centro de preparación y engorde para el resto. Fuera de una corrida no lleva fase.
create or replace function public.cost_default_phase(stype text) returns text
language sql immutable as $$
  select case stype when 'stocking' then '20' when 'traspaso' then '10' else '30' end
$$;

create or replace function public.cost_movements_phase() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.cost_centers where id = new.cost_center_id and cycle_id is not null) then
    new.phase_code := null;
  elsif new.phase_code is null then
    new.phase_code := public.cost_default_phase(new.source_type);
  end if;
  return new;
end $$;
create trigger cost_movements_phase before insert or update on public.cost_movements
  for each row execute function public.cost_movements_phase();

-- Relleno (sin pasar por el bloqueo de períodos cerrados: solo se agrega la fase).
alter table public.cost_movements disable trigger cost_movements_guard;
update public.cost_movements m set phase_code = public.cost_default_phase(m.source_type)
  from public.cost_centers c where c.id = m.cost_center_id and c.cycle_id is not null and m.phase_code is null;
alter table public.cost_movements enable trigger cost_movements_guard;

-- 3. Códigos del ERP automáticos ------------------------------------------------------
-- Si el padre tiene código del ERP, la piscina recibe "padre.NNN" (número de su nombre)
-- y la corrida "piscina.AANN" (año y número de corrida de esa piscina en el año).
-- Nunca cambia un código ya puesto ni repite uno existente.
create or replace function public.cost_fill_erp_codes(cid uuid) returns int
language plpgsql security definer set search_path = public as $$
declare d int; n int; total int := 0; maxd int;
begin
  perform set_config('acuimachala.cost_filling', '1', true);
  select coalesce(max(depth), 0) into maxd from public.cost_centers where company_id = cid;
  for d in 1..maxd loop
    with cand as (
      select c.id, case
          when c.pond_id is not null and c.kind = 'productivo' then
            p.erp_code || '.' || lpad(coalesce(substring(po.name from '(\d+)\D*$'), '0'), 3, '0')
          when c.cycle_id is not null then
            p.erp_code || '.' || to_char(y.stocking_date, 'YY') || lpad((
              select count(*) from public.cycles y2
              where y2.pond_id = y.pond_id and date_part('year', y2.stocking_date) = date_part('year', y.stocking_date)
                and (y2.stocking_date, y2.created_at) <= (y.stocking_date, y.created_at))::text, 2, '0')
        end as code
      from public.cost_centers c
      join public.cost_centers p on p.id = c.parent_id
      left join public.ponds po on po.id = c.pond_id
      left join public.cycles y on y.id = c.cycle_id
      where c.company_id = cid and c.depth = d and c.erp_code is null and p.erp_code is not null
        and (c.cycle_id is not null or (c.pond_id is not null and c.kind = 'productivo'))
    ), uniq as (
      select id, code from cand
      where code is not null
        and not exists (select 1 from public.cost_centers o where o.company_id = cid and o.erp_code = cand.code)
        and (select count(*) from cand c2 where c2.code = cand.code) = 1
    )
    update public.cost_centers c set erp_code = uniq.code from uniq where c.id = uniq.id;
    get diagnostics n = row_count;
    total := total + n;
  end loop;
  perform set_config('acuimachala.cost_filling', '', true);
  return total;
end $$;

create or replace function public.cost_centers_fill_erp() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('acuimachala.cost_filling', true), '') <> '1' then
    perform public.cost_fill_erp_codes(new.company_id);
  end if;
  return null;
end $$;
create trigger cost_centers_fill_erp after insert or update of erp_code, parent_id on public.cost_centers
  for each row execute function public.cost_centers_fill_erp();

select public.cost_fill_erp_codes(id) from public.companies;

-- 4. Seguridad ------------------------------------------------------------------------
alter table public.cost_phases enable row level security;
create policy phases_admin on public.cost_phases for all using (public.is_admin(company_id)) with check (public.is_admin(company_id));
grant select, insert, update, delete on public.cost_phases to authenticated;
grant update (phase_code) on public.cost_movements to authenticated;

-- cost_fill_erp_codes no revisa permisos por sí sola: solo la llaman triggers y el admin.
create or replace function public.fill_erp_codes(cid uuid) returns int
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin(cid) then raise exception 'Solo el administrador'; end if;
  return public.cost_fill_erp_codes(cid);
end $$;

do $$ declare f text; begin
  foreach f in array array[
    'public.cost_fill_erp_codes(uuid)', 'public.cost_seed_phases(uuid)',
    'public.cost_on_company_phases()', 'public.cost_movements_phase()', 'public.cost_centers_fill_erp()'
  ] loop
    execute format('revoke execute on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke execute on function %s from anon', f); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke execute on function %s from authenticated', f); end if;
  end loop;
end $$;
grant execute on function public.fill_erp_codes(uuid) to authenticated;
