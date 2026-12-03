-- 0013: "Gastos" pasa a ser "Costos": categorías propias, proveedores, forma de pago,
-- costos recurrentes y costos para todos los ciclos activos (indirectos, se prorratean).
--
-- - Categorías: 13 base (Aditivos … Utilidades) y las que agregue cada empresa. Cada una
--   apunta a un elemento de costo (LARVA, ALIM, INSUM, ENERG, COMB, MO, MANT, IND…).
-- - Proveedores por empresa.
-- - Un costo es de un ciclo (va a la etapa de la corrida, como en 0012) o de todos los ciclos
--   activos de una camaronera: entonces va a su centro de servicio (1.NN.901 Administración,
--   902 Mantenimiento o 903 Bombeo y canales, según el elemento) y el prorrateo del mes lo
--   reparte entre las corridas activas. Si ese centro no tiene regla, se crea una por
--   hectáreas-día hacia Engorde (30). Las reglas que ya existan se respetan.
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0012. No borra datos.

-- 1. Categorías ---------------------------------------------------------------------------
create table if not exists public.cost_categories (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null references public.companies(id) on delete cascade,
  name         text not null check (length(trim(name)) between 1 and 60),
  element_code text not null default 'IND' check (element_code ~ '^[A-Z0-9_]{1,12}$'),
  is_base      boolean not null default false,
  active       boolean not null default true,
  created_at   timestamptz not null default now()
);
create unique index if not exists cost_categories_name on public.cost_categories(company_id, lower(trim(name)));

create or replace function public.cost_seed_categories(cid uuid) returns void
language sql security definer set search_path = public as $$
  insert into public.cost_categories(company_id, name, element_code, is_base)
  select cid, v.name, v.code, true from (values
    ('Aditivos', 'INSUM'), ('Aireador', 'ENERG'), ('Alimento', 'ALIM'), ('Bombeo', 'COMB'),
    ('Diesel', 'COMB'), ('Labor', 'MO'), ('Larva', 'LARVA'), ('Mantenimiento', 'MANT'),
    ('Materiales varios', 'INSUM'), ('Otro', 'IND'), ('Trabajador', 'MO'), ('Transporte', 'IND'),
    ('Utilidades', 'ENERG')
  ) v(name, code)
  on conflict (company_id, lower(trim(name))) do nothing;
$$;

create or replace function public.cost_categories_on_company() returns trigger
language plpgsql security definer set search_path = public as $$
begin perform public.cost_seed_categories(new.id); return null; end $$;
drop trigger if exists companies_cost_categories on public.companies;
create trigger companies_cost_categories after insert on public.companies
  for each row execute function public.cost_categories_on_company();

do $$ declare r record; begin
  for r in select id from public.companies loop perform public.cost_seed_categories(r.id); end loop;
end $$;

-- 2. Proveedores --------------------------------------------------------------------------
create table if not exists public.suppliers (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  name       text not null check (length(trim(name)) between 1 and 120),
  ruc        text,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index if not exists suppliers_name on public.suppliers(company_id, lower(trim(name)));

alter table public.cost_categories enable row level security;
alter table public.suppliers enable row level security;
drop policy if exists cost_categories_select on public.cost_categories;
drop policy if exists cost_categories_admin on public.cost_categories;
create policy cost_categories_select on public.cost_categories for select using (public.is_member(company_id));
create policy cost_categories_admin on public.cost_categories for all using (public.is_admin(company_id)) with check (public.is_admin(company_id));
drop policy if exists suppliers_select on public.suppliers;
drop policy if exists suppliers_admin on public.suppliers;
create policy suppliers_select on public.suppliers for select using (public.is_member(company_id));
create policy suppliers_admin on public.suppliers for all using (public.is_admin(company_id)) with check (public.is_admin(company_id));
grant select, insert, update on public.cost_categories, public.suppliers to authenticated;

-- 3. Columnas nuevas del costo ---------------------------------------------------------
alter table public.expenses
  add column if not exists category_id    uuid references public.cost_categories(id),
  add column if not exists supplier_id    uuid references public.suppliers(id),
  add column if not exists payment_method text,
  add column if not exists recurring      boolean not null default false,
  add column if not exists farm_id        uuid references public.farms(id);
alter table public.expenses alter column cycle_id drop not null;
-- La categoría ya no es una lista fija: guarda el nombre (category_id manda).
alter table public.expenses drop constraint if exists expenses_category_check;
create index if not exists expenses_farm_idx on public.expenses(farm_id) where farm_id is not null;
create index if not exists expenses_company_date on public.expenses(company_id, date);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'expenses_pago') then
    alter table public.expenses add constraint expenses_pago
      check (payment_method is null or payment_method in ('efectivo','transferencia','cheque','tarjeta','credito')) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'expenses_destino') then
    alter table public.expenses add constraint expenses_destino
      check (cycle_id is not null or farm_id is not null) not valid;
  end if;
end $$;

-- Los costos anteriores pasan a la categoría base equivalente (mismo elemento de costo).
-- Sin disparadores: no es una corrección del usuario y el libro no cambia.
alter table public.expenses disable trigger user;
update public.expenses e set category_id = c.id
  from public.cost_categories c
 where e.category_id is null and c.company_id = e.company_id and c.is_base
   and c.name = case e.category when 'energia' then 'Utilidades' when 'insumos' then 'Aditivos'
                  when 'mano_obra' then 'Labor' when 'combustible' then 'Diesel' when 'otros' then 'Otro' end;
alter table public.expenses enable trigger user;

-- Proveedores escritos a mano en costos anteriores: pasan al catálogo.
insert into public.suppliers(company_id, name)
  select distinct on (company_id, lower(trim(supplier))) company_id, trim(supplier)
    from public.expenses where coalesce(trim(supplier), '') <> ''
  on conflict (company_id, lower(trim(name))) do nothing;
alter table public.expenses disable trigger user;
update public.expenses e set supplier_id = s.id
  from public.suppliers s
 where e.supplier_id is null and s.company_id = e.company_id and lower(trim(s.name)) = lower(trim(e.supplier));
alter table public.expenses enable trigger user;

-- 4. Misma empresa: un costo de todos los ciclos no tiene ciclo, tiene camaronera ------------
create or replace function public.check_expense_company() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.cycle_id is not null then
    if not exists (select 1 from public.cycles where id = new.cycle_id and company_id = new.company_id) then
      raise exception 'El registro no pertenece a la misma empresa';
    end if;
  elsif not exists (select 1 from public.farms where id = new.farm_id and company_id = new.company_id) then
    raise exception 'Elige la camaronera del costo';
  end if;
  if new.category_id is not null and not exists (select 1 from public.cost_categories where id = new.category_id and company_id = new.company_id) then
    raise exception 'La categoría es de otra empresa';
  end if;
  if new.supplier_id is not null and not exists (select 1 from public.suppliers where id = new.supplier_id and company_id = new.company_id) then
    raise exception 'El proveedor es de otra empresa';
  end if;
  return new;
end $$;
drop trigger if exists expenses_same_company on public.expenses;
create trigger expenses_same_company before insert or update on public.expenses
  for each row execute function public.check_expense_company();

-- 5. Centro de servicio de la camaronera (lo crea si falta) y su regla de prorrateo ---------
create or replace function public.cost_service_code(ecode text) returns text
language sql immutable as $$
  select case when ecode in ('COMB','ENERG') then '903' when ecode = 'MANT' then '902' else '901' end
$$;

create or replace function public.cost_farm_service(fid uuid, scode text) returns uuid
language plpgsql security definer set search_path = public as $$
declare f record; farm_node uuid; farm_path text; node uuid;
begin
  select * into f from public.farms where id = fid;
  if f.id is null then raise exception 'Camaronera no encontrada'; end if;
  farm_node := public.cost_ensure_farm(fid);
  select path into farm_path from public.cost_centers where id = farm_node;
  select id into node from public.cost_centers where parent_id = farm_node and code = scode;
  if node is null then
    insert into public.cost_centers(company_id, parent_id, code, name, kind)
    values (f.company_id, farm_node, scode,
      case scode when '901' then 'Administración' when '902' then 'Mantenimiento' when '903' then 'Bombeo y canales'
                 when '904' then 'Laboratorio y calidad' else 'Seguridad y servicios' end,
      case scode when '901' then 'administrativo' else 'servicio' end)
    returning id into node;
  end if;
  -- Sin regla propia, se reparte entre las corridas activas de la camaronera por hectáreas-día.
  if not exists (select 1 from public.allocation_rules where from_center_id = node) then
    insert into public.allocation_rules(company_id, name, from_center_id, basis, scope_path, target_stage, step_order, valid_from)
    values (f.company_id, 'Costos de todos los ciclos · ' || f.name || ' ' || scode, node, 'hectareas_dia', farm_path, '30', 100, date '2000-01-01');
  end if;
  return node;
end $$;

-- 6. Elemento del costo: el de su categoría; si no, el de la categoría anterior ----------------
create or replace function public.cost_expense_element(cat text) returns text
language sql immutable as $$
  select case cat when 'energia' then 'ENERG' when 'insumos' then 'INSUM' when 'mano_obra' then 'MO'
                  when 'combustible' then 'COMB' else 'IND' end
$$;

create or replace function public.cost_on_expense() returns trigger
language plpgsql security definer set search_path = public as $$
declare stage text; sown date; elem text; center uuid;
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.companies where id = old.company_id) then
      perform public.cost_sync_source(old.company_id, 'expense', old.id, null, 'IND', old.date, null, null, 0);
    end if;
    return null;
  end if;
  select element_code into elem from public.cost_categories where id = new.category_id;
  elem := coalesce(elem, public.cost_expense_element(new.category));
  if public.cost_element_id(new.company_id, elem) is null then elem := 'IND'; end if;
  if new.cycle_id is null then
    -- Todos los ciclos activos: al centro de servicio; el prorrateo lo lleva a las corridas.
    center := public.cost_farm_service(new.farm_id, public.cost_service_code(elem));
  else
    stage := new.phase_code;
    if stage is null then
      select stocking_date into sown from public.cycles where id = new.cycle_id;
      stage := case when sown is not null and new.date < sown then '10' else '30' end;
    end if;
    center := public.cost_stage(new.cycle_id, stage);
  end if;
  perform public.cost_sync_source(new.company_id, 'expense', new.id, center,
    elem, new.date, new.quantity, new.unit,
    case when new.voided_at is null then new.amount else 0 end,
    coalesce(nullif(trim(new.invoice_number), ''), case when new.doc_number is not null then 'GAS-' || lpad(new.doc_number::text, 6, '0') end),
    coalesce(new.note, new.supplier));
  return null;
end $$;

-- 7. Costo indirecto prorrateado a un ciclo (para el costo por libra del ciclo) --------------
-- El libro solo lo lee la administración; esta función da a cualquier miembro el total.
create or replace function public.cycle_indirect_cost(p_cycle uuid) returns numeric
language plpgsql stable security definer set search_path = public as $$
declare cid uuid; corrida record; total numeric;
begin
  select company_id into cid from public.cycles where id = p_cycle;
  if cid is null or not public.is_member(cid) then return 0; end if;
  select id, path into corrida from public.cost_centers where cycle_id = p_cycle;
  if corrida.id is null then return 0; end if;
  select coalesce(sum(m.amount), 0) into total
    from public.cost_movements m join public.cost_centers c on c.id = m.cost_center_id
   where m.company_id = cid and m.source_type = 'allocation' and (c.id = corrida.id or c.path like corrida.path || '.%');
  return total;
end $$;
grant execute on function public.cycle_indirect_cost(uuid) to authenticated;

-- 8. Ciclos activos por camaronera (para el aviso del formulario) ---------------------------
create or replace function public.farm_active_cycles(cid uuid, d date) returns table (farm_id uuid, cycles int, hectares numeric)
language sql stable security definer set search_path = public as $$
  select p.farm_id, count(*)::int, coalesce(sum(p.hectares), 0)
    from public.cycles y join public.ponds p on p.id = y.pond_id
   where y.company_id = cid and public.is_member(cid)
     and y.stocking_date <= (date_trunc('month', d) + interval '1 month - 1 day')::date
     and (y.closed_at is null or y.closed_at >= date_trunc('month', d)::date)
   group by p.farm_id
$$;
grant execute on function public.farm_active_cycles(uuid, date) to authenticated;
