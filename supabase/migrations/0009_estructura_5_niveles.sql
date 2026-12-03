-- Centros de costos en 5 niveles, igual que el ERP de la empresa:
--   1 Empresa (CAMARONERAS)
--   1.12 Camaronera
--   1.12.001 Piscina
--   1.12.001.2601 Corrida (corrida 01 de 2026 de esa piscina)
--   1.12.001.2601.10 Etapa de la corrida (10 Preparación, 20 Siembra, 30 Engorde,
--                    40 Cosecha, 50 Cierre de corrida, 90 Ajustes autorizados)
-- y 1.12.901 … 905 (administración y servicios de cada camaronera).
--
-- El código de cada centro ES su código del ERP. Los costos se registran en las etapas;
-- piscina, corrida, camaronera y empresa suman. No borra datos: reubica el árbol y pasa
-- los costos ya registrados en cada corrida a su etapa (según la fase de 0008).

-- 1. Camaroneras ------------------------------------------------------------------------
create table if not exists public.farms (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  code       text not null check (code ~ '^[0-9]{1,4}$'),
  name       text not null check (length(trim(name)) > 0),
  created_at timestamptz not null default now(),
  unique (company_id, code)
);
create index if not exists farms_company on public.farms(company_id);

alter table public.ponds add column if not exists farm_id uuid references public.farms(id);
-- Dos camaroneras pueden tener cada una su "Piscina 01".
alter table public.ponds drop constraint if exists ponds_company_id_name_key;
create unique index if not exists ponds_farm_name on public.ponds(company_id, coalesce(farm_id, '00000000-0000-0000-0000-000000000000'::uuid), name);

alter table public.cost_centers add column if not exists farm_id uuid references public.farms(id) on delete set null;
create unique index if not exists cost_centers_farm on public.cost_centers(farm_id) where farm_id is not null;
alter table public.cost_centers drop constraint if exists cost_centers_kind_check;
alter table public.cost_centers add constraint cost_centers_kind_check
  check (kind in ('agrupador','productivo','servicio','administrativo','comun','preparacion','etapa'));

alter table public.allocation_rules add column if not exists target_stage text not null default '30';

-- 2. Path = código del ERP --------------------------------------------------------------
-- Si el código del ERP sigue al path, cambia con él. Durante la reestructuración se permite
-- crear etapas bajo corridas que aún tienen costos (luego se mueven a la etapa).
create or replace function public.cost_centers_path() returns trigger
language plpgsql security definer set search_path = public as $$
declare par record;
begin
  if new.parent_id is null then
    new.path := new.code; new.depth := 0;
  else
    select company_id, path, depth into par from public.cost_centers where id = new.parent_id;
    if par is null then raise exception 'El centro padre no existe'; end if;
    if par.company_id <> new.company_id then raise exception 'El centro padre es de otra empresa'; end if;
    if tg_op = 'UPDATE' and (par.path = old.path or par.path like old.path || '.%') then
      raise exception 'Un centro no puede quedar debajo de sí mismo';
    end if;
    if coalesce(current_setting('acuimachala.restructure', true), '') <> '1'
       and exists (select 1 from public.cost_movements m where m.cost_center_id = new.parent_id) then
      raise exception 'El centro % ya tiene costos registrados; regístralos en un centro hijo antes de dividirlo', par.path;
    end if;
    new.path := par.path || '.' || new.code; new.depth := par.depth + 1;
  end if;
  if tg_op = 'INSERT' then
    if new.erp_code is null and new.path ~ '^[0-9]+(\.[0-9]+)*$' then new.erp_code := new.path; end if;
  elsif old.erp_code is not distinct from old.path and new.erp_code is not distinct from old.erp_code then
    new.erp_code := new.path;
  end if;
  if new.pond_id is not null and not exists (select 1 from public.ponds where id = new.pond_id and company_id = new.company_id) then
    raise exception 'La piscina no pertenece a la misma empresa';
  end if;
  if new.cycle_id is not null and not exists (select 1 from public.cycles where id = new.cycle_id and company_id = new.company_id) then
    raise exception 'El ciclo no pertenece a la misma empresa';
  end if;
  if new.farm_id is not null and not exists (select 1 from public.farms where id = new.farm_id and company_id = new.company_id) then
    raise exception 'La camaronera no pertenece a la misma empresa';
  end if;
  return new;
end $$;
drop trigger if exists cost_centers_path on public.cost_centers;
create trigger cost_centers_path before insert or update of parent_id, code, company_id, pond_id, cycle_id, farm_id on public.cost_centers
  for each row execute function public.cost_centers_path();

create or replace function public.cost_centers_repath() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.path is distinct from old.path then
    update public.cost_centers
      set path = new.path || substr(path, length(old.path) + 1),
          depth = depth + (new.depth - old.depth),
          erp_code = case when erp_code = path then new.path || substr(path, length(old.path) + 1) else erp_code end
      where company_id = new.company_id and path like old.path || '.%';
  end if;
  return null;
end $$;

-- El relleno de 0008 queda reemplazado: el código del ERP sale del path.
drop trigger if exists cost_centers_fill_erp on public.cost_centers;
create or replace function public.cost_fill_erp_codes(cid uuid) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.cost_centers set erp_code = path
    where company_id = cid and erp_code is null and path ~ '^[0-9]+(\.[0-9]+)*$';
  get diagnostics n = row_count;
  return n;
end $$;

-- 3. Semilla de empresa: raíz "1", niveles y fases -------------------------------------------
create or replace function public.cost_seed_company(cid uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.cost_center_levels(company_id, depth, name) values
    (cid, 0, 'Empresa'), (cid, 1, 'Camaronera'), (cid, 2, 'Piscina'), (cid, 3, 'Corrida'), (cid, 4, 'Etapa de la corrida')
  on conflict (company_id, depth) do nothing;
  insert into public.cost_centers(company_id, code, name, kind)
    select cid, '1', c.name, 'agrupador' from public.companies c
    where c.id = cid and not exists (select 1 from public.cost_centers where company_id = cid and parent_id is null);
  perform public.cost_seed_phases(cid);
  insert into public.cost_elements(company_id, code, name, behavior, sort_order) values
    (cid, 'LARVA',   'Larva / postlarva',                 'directo',       10),
    (cid, 'ALIM',    'Alimento balanceado',               'directo',       20),
    (cid, 'INSUM',   'Insumos (probióticos, cal, melaza)', 'directo',       30),
    (cid, 'ENERG',   'Energía eléctrica',                 'directo',       40),
    (cid, 'COMB',    'Combustible y bombeo',              'indirecto',     50),
    (cid, 'MO',      'Mano de obra de campo',             'indirecto',     60),
    (cid, 'PREP',    'Preparación de piscina',            'directo',       70),
    (cid, 'MANT',    'Mantenimiento',                     'indirecto',     80),
    (cid, 'DEPR',    'Depreciación',                      'indirecto',     90),
    (cid, 'IND',     'Otros indirectos',                  'indirecto',    100),
    (cid, 'COSECHA', 'Cosecha',                           'directo',      110),
    (cid, 'ADMIN',   'Administración central',            'gasto_periodo',120)
  on conflict do nothing;
end $$;

-- 4. Camaronera → centro ------------------------------------------------------------------
create or replace function public.cost_ensure_farm(fid uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare f record; root uuid; node uuid;
begin
  select * into f from public.farms where id = fid;
  select id into node from public.cost_centers where farm_id = fid;
  if node is not null then return node; end if;
  perform public.cost_seed_company(f.company_id);
  select id into root from public.cost_centers where company_id = f.company_id and parent_id is null;
  -- Un agrupador ya creado con ese código (por ejemplo al importar) pasa a ser la camaronera.
  select id into node from public.cost_centers where parent_id = root and code = f.code;
  if node is not null then
    update public.cost_centers set farm_id = fid, name = f.name, kind = 'agrupador' where id = node;
  else
    insert into public.cost_centers(company_id, parent_id, code, name, kind, farm_id)
      values (f.company_id, root, f.code, f.name, 'agrupador', fid) returning id into node;
  end if;
  return node;
end $$;

create or replace function public.cost_on_farm() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then perform public.cost_ensure_farm(new.id);
  else update public.cost_centers set code = new.code, name = new.name where farm_id = new.id; end if;
  return null;
end $$;
drop trigger if exists farms_cost on public.farms;
create trigger farms_cost after insert or update of code, name on public.farms
  for each row execute function public.cost_on_farm();

-- Camaronera de una piscina sin camaronera: la única que haya, o "00 Camaronera por asignar".
create or replace function public.cost_default_farm(cid uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare fid uuid;
begin
  if (select count(*) from public.farms where company_id = cid and code <> '00') = 1 then
    select id into fid from public.farms where company_id = cid and code <> '00';
    return fid;
  end if;
  select id into fid from public.farms where company_id = cid and code = '00';
  if fid is null then
    insert into public.farms(company_id, code, name) values (cid, '00', 'Camaronera por asignar') returning id into fid;
  end if;
  return fid;
end $$;

create or replace function public.ponds_default_farm() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.farm_id is null then new.farm_id := public.cost_default_farm(new.company_id); end if;
  if not exists (select 1 from public.farms where id = new.farm_id and company_id = new.company_id) then
    raise exception 'La camaronera no pertenece a la misma empresa';
  end if;
  return new;
end $$;
drop trigger if exists ponds_default_farm on public.ponds;
create trigger ponds_default_farm before insert or update of farm_id on public.ponds
  for each row execute function public.ponds_default_farm();

-- 5. Piscina, corrida y etapas ---------------------------------------------------------------
-- Número de la piscina a partir de su nombre: "P7" → 007, "Piscina 12" → 012.
create or replace function public.cost_pond_code(n text) returns text
language sql immutable as $$
  select lpad(right(coalesce(substring(n from '(\d+)\D*$'), '0'), 3), 3, '0')
$$;

create or replace function public.cost_ensure_pond(pid uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare p record; farm_node uuid; node record; c text; nid uuid;
begin
  select * into p from public.ponds where id = pid;
  farm_node := public.cost_ensure_farm(coalesce(p.farm_id, public.cost_default_farm(p.company_id)));
  select id, parent_id, code into node from public.cost_centers where pond_id = pid and kind = 'productivo';
  c := public.cost_pond_code(p.name);
  if exists (select 1 from public.cost_centers where parent_id = farm_node and code = c and id is distinct from node.id) then
    c := c || '-' || left(replace(pid::text, '-', ''), 4);
  end if;
  if node.id is null then
    insert into public.cost_centers(company_id, parent_id, code, name, kind, pond_id, hectares, valid_from)
      values (p.company_id, farm_node, c, 'Piscina ' || p.name, 'productivo', pid, p.hectares, p.created_at::date)
      returning id into nid;
  else
    nid := node.id;
    if node.parent_id is distinct from farm_node or node.code !~ '^[0-9]{3}' then
      update public.cost_centers set parent_id = farm_node,
        code = case when node.code ~ '^[0-9]{3}' and node.parent_id = farm_node then node.code else c end
        where id = nid;
    end if;
  end if;
  -- Costos de preparación antes de sembrar: pasan a la etapa 10 de la corrida al sembrar.
  if not exists (select 1 from public.cost_centers where pond_id = pid and kind = 'preparacion') then
    insert into public.cost_centers(company_id, parent_id, code, name, kind, pond_id, hectares, valid_from)
      values (p.company_id, nid, 'PREP', 'Preparación antes de sembrar ' || p.name, 'preparacion', pid, p.hectares, p.created_at::date);
  end if;
  return nid;
end $$;

create or replace function public.cost_on_pond() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' or new.farm_id is distinct from old.farm_id or new.name is distinct from old.name then
    perform public.cost_ensure_pond(new.id);
  end if;
  if tg_op = 'UPDATE' and (new.hectares is distinct from old.hectares or new.name is distinct from old.name) then
    update public.cost_centers set hectares = new.hectares where pond_id = new.id
      or parent_id in (select id from public.cost_centers where pond_id = new.id);
    update public.cost_centers set name = 'Piscina ' || new.name where pond_id = new.id and kind = 'productivo';
  end if;
  return null;
end $$;

-- Etapas de una corrida (una por fase del catálogo).
create or replace function public.cost_ensure_stages(corrida uuid) returns void
language plpgsql security definer set search_path = public as $$
declare c record;
begin
  select * into c from public.cost_centers where id = corrida;
  perform public.cost_seed_phases(c.company_id);
  insert into public.cost_centers(company_id, parent_id, code, name, kind, hectares, valid_from, valid_to)
    select c.company_id, c.id, ph.code, ph.name, 'etapa', c.hectares, c.valid_from, c.valid_to
    from public.cost_phases ph
    where ph.company_id = c.company_id
      and not exists (select 1 from public.cost_centers s where s.parent_id = c.id and s.code = ph.code)
    order by ph.sort_order;
end $$;

-- Corrida: código AANN = año de siembra + número de corrida de esa piscina en el año.
create or replace function public.cost_ensure_cycle(cyid uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare y record; pond_node uuid; prep uuid; node record; c text; n int; e record; d date; stage10 uuid; nid uuid;
begin
  select cy.*, p.name as pond_name, p.hectares as pond_ha into y
    from public.cycles cy join public.ponds p on p.id = cy.pond_id where cy.id = cyid;
  pond_node := public.cost_ensure_pond(y.pond_id);
  select id, parent_id, code into node from public.cost_centers where cycle_id = cyid;
  if node.id is not null and node.parent_id = pond_node and node.code ~ '^[0-9]{4}' then
    perform public.cost_ensure_stages(node.id);
    return node.id;
  end if;
  select count(*) into n from public.cycles y2
    where y2.pond_id = y.pond_id and date_part('year', y2.stocking_date) = date_part('year', y.stocking_date)
      and (y2.stocking_date, y2.created_at) <= (y.stocking_date, y.created_at);
  c := to_char(y.stocking_date, 'YY') || lpad(greatest(n, 1)::text, 2, '0');
  while exists (select 1 from public.cost_centers where parent_id = pond_node and code = c and id is distinct from node.id) loop
    n := n + 1; c := to_char(y.stocking_date, 'YY') || lpad(n::text, 2, '0');
  end loop;
  if node.id is not null then
    update public.cost_centers set parent_id = pond_node, code = c where id = node.id;
    perform public.cost_ensure_stages(node.id);
    return node.id;
  end if;
  insert into public.cost_centers(company_id, parent_id, code, name, kind, cycle_id, hectares, valid_from, valid_to)
    values (y.company_id, pond_node, c, 'Corrida ' || right(c, 2) || '-' || to_char(y.stocking_date, 'YYYY') || ' · ' || y.pond_name,
            'productivo', cyid, y.pond_ha, y.stocking_date, y.closed_at)
    returning id into nid;
  perform public.cost_ensure_stages(nid);
  perform public.cost_sync_source(y.company_id, 'stocking', cyid, public.cost_stage(cyid, '20'), 'LARVA', y.stocking_date,
    y.larvae_stocked / 1000.0, 'millar', y.larvae_cost, null, y.hatchery);
  -- La preparación acumulada en la piscina pasa a la etapa 10 de la corrida.
  select id into prep from public.cost_centers where pond_id = y.pond_id and kind = 'preparacion';
  stage10 := public.cost_stage(cyid, '10');
  d := case when public.cost_period_is_open(y.company_id, y.stocking_date) then y.stocking_date else current_date end;
  for e in select cost_element_id, sum(amount) as bal from public.cost_movements
           where cost_center_id = prep group by cost_element_id having sum(amount) <> 0 loop
    insert into public.cost_movements(company_id, cost_center_id, cost_element_id, date, amount, source_type, source_id, note)
      values (y.company_id, prep, e.cost_element_id, d, -e.bal, 'traspaso', cyid, 'Traspaso a la corrida ' || c),
             (y.company_id, coalesce(stage10, nid), e.cost_element_id, d, e.bal, 'traspaso', cyid, 'Preparación de la piscina');
  end loop;
  return nid;
end $$;

-- Etapa de una corrida (la crea si falta). Si la fase no existe, usa Engorde (30).
create or replace function public.cost_stage(cyid uuid, stage text) returns uuid
language plpgsql security definer set search_path = public as $$
declare corrida uuid; sid uuid;
begin
  select id into corrida from public.cost_centers where cycle_id = cyid;
  if corrida is null then corrida := public.cost_ensure_cycle(cyid); end if;
  select id into sid from public.cost_centers where parent_id = corrida and code = stage and kind = 'etapa';
  if sid is null then
    perform public.cost_ensure_stages(corrida);
    select id into sid from public.cost_centers where parent_id = corrida and code = stage and kind = 'etapa';
  end if;
  if sid is null and stage <> '30' then return public.cost_stage(cyid, '30'); end if;
  return sid;
end $$;

create or replace function public.cost_on_cycle() returns trigger
language plpgsql security definer set search_path = public as $$
declare node uuid;
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.companies where id = old.company_id) then
      perform public.cost_sync_source(old.company_id, 'stocking', old.id, null, 'LARVA', old.stocking_date, null, null, 0);
    end if;
    return null;
  end if;
  if tg_op = 'INSERT' then perform public.cost_ensure_cycle(new.id); return null; end if;
  node := public.cost_ensure_cycle(new.id);
  update public.cost_centers set valid_from = new.stocking_date, valid_to = new.closed_at
    where (id = node or parent_id = node) and (valid_from, valid_to) is distinct from (new.stocking_date, new.closed_at);
  perform public.cost_sync_source(new.company_id, 'stocking', new.id, public.cost_stage(new.id, '20'), 'LARVA', new.stocking_date,
    new.larvae_stocked / 1000.0, 'millar', new.larvae_cost, null, new.hatchery);
  return null;
end $$;

create or replace function public.cost_on_feeding() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.companies where id = old.company_id) then
      perform public.cost_sync_source(old.company_id, 'feeding', old.id, null, 'ALIM', old.date, null, null, 0);
    end if;
    return null;
  end if;
  perform public.cost_sync_source(new.company_id, 'feeding', new.id, public.cost_stage(new.cycle_id, '30'),
    'ALIM', new.date, new.kg, 'kg', new.cost, null, new.brand);
  return null;
end $$;

create or replace function public.cost_on_expense() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.companies where id = old.company_id) then
      perform public.cost_sync_source(old.company_id, 'expense', old.id, null, 'IND', old.date, null, null, 0);
    end if;
    return null;
  end if;
  perform public.cost_sync_source(new.company_id, 'expense', new.id, public.cost_stage(new.cycle_id, '30'),
    public.cost_expense_element(new.category), new.date, null, null, new.amount, null, new.note);
  return null;
end $$;

-- La fase del movimiento es la etapa donde está.
create or replace function public.cost_movements_phase() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  select case when kind = 'etapa' then code end into new.phase_code from public.cost_centers where id = new.cost_center_id;
  return new;
end $$;

-- 6. Prorrateo hacia una etapa de las corridas activas ------------------------------------------
create or replace function public.run_allocation(cid uuid, p date) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  per date := public.cost_period(p);
  per_end date := (public.cost_period(p) + interval '1 month - 1 day')::date;
  run uuid; r record; e record; t record; old_run record;
  total_w numeric; n int; i int; acc numeric; amt numeric; warns text[] := '{}';
begin
  if not public.is_admin(cid) then raise exception 'Solo el administrador puede correr el prorrateo'; end if;
  if not public.cost_period_is_open(cid, per) then
    raise exception 'El período % está cerrado', to_char(per, 'MM/YYYY') using errcode = 'P0001';
  end if;
  for old_run in select id from public.allocation_runs where company_id = cid and period = per and status = 'aplicado' loop
    perform public.reverse_allocation(old_run.id);
  end loop;
  insert into public.allocation_runs(company_id, period) values (cid, per) returning id into run;
  create temp table if not exists _alloc_targets (center_id uuid, w numeric) on commit drop;

  for r in select ar.*, fc.path as from_path from public.allocation_rules ar
           join public.cost_centers fc on fc.id = ar.from_center_id
           where ar.company_id = cid and ar.valid_from <= per_end and (ar.valid_to is null or ar.valid_to >= per)
           order by ar.step_order, ar.created_at loop
    truncate _alloc_targets;
    if r.basis = 'fijo' then
      insert into _alloc_targets
        select c.id, s.value::numeric from jsonb_each_text(r.fixed_shares) s
        join public.cost_centers c on c.id = s.key::uuid and c.company_id = cid
        where c.kind <> 'agrupador' and not exists (select 1 from public.cost_centers h where h.parent_id = c.id);
    else
      insert into _alloc_targets
        select st.id,
          case r.basis
            when 'hectareas' then coalesce(c.hectares, 0)
            when 'hectareas_dia' then coalesce(c.hectares, 0) *
              (least(per_end, coalesce(y.closed_at, per_end)) - greatest(per, y.stocking_date) + 1)
            when 'kg_alimento' then (select coalesce(sum(f.kg), 0) from public.feedings f
                                     where f.cycle_id = y.id and f.date between per and per_end)
            when 'muestreos' then (select count(*) from public.samplings s
                                   where s.cycle_id = y.id and s.date between per and per_end)
          end
        from public.cost_centers c
        join public.cycles y on y.id = c.cycle_id
        join public.cost_centers st on st.parent_id = c.id and st.kind = 'etapa' and st.code = r.target_stage
        where c.company_id = cid
          and (r.scope_path is null or c.path = r.scope_path or c.path like r.scope_path || '.%')
          and y.stocking_date <= per_end and (y.closed_at is null or y.closed_at >= per);
    end if;
    delete from _alloc_targets where center_id = r.from_center_id or coalesce(w, 0) <= 0;
    select coalesce(sum(w), 0), count(*) into total_w, n from _alloc_targets;

    for e in select m.cost_element_id, sum(m.amount) as bal from public.cost_movements m
             where m.cost_center_id = r.from_center_id and m.period = per
             group by m.cost_element_id having sum(m.amount) <> 0 loop
      if n = 0 then
        warns := warns || format('%s: sin corridas activas con base %s en el período; el costo quedó en %s', r.name, r.basis, r.from_path);
        exit;
      end if;
      insert into public.cost_movements(company_id, cost_center_id, cost_element_id, date, amount, source_type, source_id, allocation_run_id, note)
        values (cid, r.from_center_id, e.cost_element_id, per_end, -e.bal, 'allocation', r.id, run, 'Prorrateo: ' || r.name);
      acc := 0; i := 0;
      for t in select * from _alloc_targets order by w, center_id loop
        i := i + 1;
        amt := case when i = n then e.bal - acc else round(e.bal * t.w / total_w, 2) end;
        acc := acc + amt;
        if amt <> 0 then
          insert into public.cost_movements(company_id, cost_center_id, cost_element_id, date, amount, source_type, source_id, allocation_run_id, note)
            values (cid, t.center_id, e.cost_element_id, per_end, amt, 'allocation', r.id, run, 'Prorrateo desde ' || r.from_path);
        end if;
      end loop;
    end loop;
  end loop;
  update public.allocation_runs set warnings = warns where id = run;
  return run;
end $$;

-- 7. Costo de una corrida para el ERP: suma de toda su rama -----------------------------------
create or replace function public.erp_cycle_cost(key_hash text, p_cycle_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare cid uuid := public.erp_company(key_hash); c record; total numeric; lb numeric; elems jsonb; stages jsonb;
begin
  select cc.* into c from public.cost_centers cc where cc.cycle_id = p_cycle_id and cc.company_id = cid;
  if c.id is null then raise exception 'Corrida no encontrada' using errcode = 'P0002'; end if;
  create temp table if not exists _cycle_movs (cost_element_id uuid, center_code text, amount numeric) on commit drop;
  truncate _cycle_movs;
  insert into _cycle_movs
    select m.cost_element_id, coalesce(s.erp_code, s.path), m.amount from public.cost_movements m
    join public.cost_centers s on s.id = m.cost_center_id
    where s.company_id = cid and (s.id = c.id or s.path like c.path || '.%');
  select coalesce(sum(amount), 0) into total from _cycle_movs;
  select coalesce(sum(pounds), 0) into lb from public.harvests h where h.cycle_id = p_cycle_id;
  select coalesce(jsonb_agg(jsonb_build_object('code', e.code, 'name', e.name, 'amount', s.amt) order by e.sort_order), '[]'::jsonb)
    into elems from (select cost_element_id, sum(amount) amt from _cycle_movs group by 1) s
    join public.cost_elements e on e.id = s.cost_element_id;
  select coalesce(jsonb_agg(jsonb_build_object('cost_center_code', center_code, 'amount', amt) order by center_code), '[]'::jsonb)
    into stages from (select center_code, sum(amount) amt from _cycle_movs group by 1) s;
  return jsonb_build_object('cycle_id', p_cycle_id, 'cost_center_code', coalesce(c.erp_code, c.path),
    'total_cost', total, 'harvested_lb', lb, 'cost_per_lb', case when lb > 0 then round(total / lb, 4) end,
    'elements', elems, 'stages', stages);
end $$;

-- 8. Reestructurar lo que ya existe -------------------------------------------------------------
do $$
declare co record; r record; root record; fid uuid; fcode text; st uuid;
begin
  perform set_config('acuimachala.restructure', '1', true);
  alter table public.cost_movements disable trigger cost_movements_guard;

  for co in select id, name from public.companies loop
    perform public.cost_seed_company(co.id);
    update public.cost_center_levels set name = x.name
      from (values (0, 'Empresa'), (1, 'Camaronera'), (2, 'Piscina'), (3, 'Corrida'), (4, 'Etapa de la corrida')) as x(depth, name)
      where company_id = co.id and cost_center_levels.depth = x.depth;
    insert into public.cost_center_levels(company_id, depth, name) values
      (co.id, 3, 'Corrida'), (co.id, 4, 'Etapa de la corrida') on conflict do nothing;

    select * into root from public.cost_centers where company_id = co.id and parent_id is null;
    -- Importación de una sola camaronera (raíz "1.12"): esa es la camaronera.
    if root.erp_code ~ '^1\.[0-9]{1,4}$' then
      insert into public.farms(company_id, code, name)
        values (co.id, split_part(root.erp_code, '.', 2), 'Camaronera ' || split_part(root.erp_code, '.', 2))
        on conflict do nothing;
    end if;
    update public.cost_centers set code = '1', erp_code = '1' where id = root.id;

    -- Agrupadores importados como camaroneras (código del ERP "1.NN").
    -- Primero el agrupador toma el código "NN"; al crear la camaronera, su trigger lo adopta
    -- (cost_ensure_farm busca un hijo de la raíz con ese código) en vez de crear otro centro.
    for r in select * from public.cost_centers where parent_id = root.id and erp_code ~ '^1\.[0-9]{1,4}$'
             and kind = 'agrupador' and farm_id is null loop
      fcode := split_part(r.erp_code, '.', 2);
      if not exists (select 1 from public.cost_centers where parent_id = root.id and code = fcode and id <> r.id) then
        update public.cost_centers set code = fcode, erp_code = null where id = r.id;
      end if;
      insert into public.farms(company_id, code, name) values (co.id, fcode, r.name)
        on conflict (company_id, code) do nothing;
    end loop;
    for r in select id from public.farms where company_id = co.id loop perform public.cost_ensure_farm(r.id); end loop;

    -- Piscinas: a la camaronera de su código del ERP (0008) o a la por defecto.
    for r in select p.id, c.erp_code from public.ponds p
             left join public.cost_centers c on c.pond_id = p.id and c.kind = 'productivo'
             where p.company_id = co.id and p.farm_id is null loop
      fcode := case when r.erp_code ~ '^1\.[0-9]{1,4}\.' then split_part(r.erp_code, '.', 2) end;
      select id into fid from public.farms where company_id = co.id and code = fcode;
      update public.ponds set farm_id = coalesce(fid, public.cost_default_farm(co.id)) where id = r.id;
    end loop;
    for r in select id from public.ponds where company_id = co.id order by created_at loop
      update public.cost_centers set erp_code = null where pond_id = r.id and kind = 'productivo';
      perform public.cost_ensure_pond(r.id);
    end loop;

    -- Administración y servicios 9xx importados: bajo su camaronera.
    for r in select * from public.cost_centers where company_id = co.id and erp_code ~ '^1\.[0-9]{1,4}\.9[0-9]{2}$' loop
      select c.id into st from public.cost_centers c join public.farms f on f.id = c.farm_id
        where f.company_id = co.id and f.code = split_part(r.erp_code, '.', 2);
      if st is not null then
        update public.cost_centers set parent_id = st, code = split_part(r.erp_code, '.', 3), erp_code = null where id = r.id;
      end if;
    end loop;

    -- Corridas: código AANN, etapas y sus costos a la etapa (fase de 0008, o engorde).
    for r in select id from public.cycles where company_id = co.id order by stocking_date, created_at loop
      update public.cost_centers set erp_code = null where cycle_id = r.id;
      perform public.cost_ensure_cycle(r.id);
      update public.cost_movements m set cost_center_id = public.cost_stage(r.id, coalesce(m.phase_code, public.cost_default_phase(m.source_type)))
        where m.cost_center_id = (select id from public.cost_centers where cycle_id = r.id);
    end loop;

    perform public.cost_fill_erp_codes(co.id);
  end loop;
  update public.allocation_rules set scope_path = '1' || substr(scope_path, 4) where scope_path like 'EMP%';

  alter table public.cost_movements enable trigger cost_movements_guard;
  perform set_config('acuimachala.restructure', '', true);
end $$;

-- 9. Seguridad --------------------------------------------------------------------------------
alter table public.farms enable row level security;
drop policy if exists farms_select on public.farms;
drop policy if exists farms_write on public.farms;
create policy farms_select on public.farms for select using (public.is_member(company_id));
create policy farms_write on public.farms for all using (public.is_admin(company_id)) with check (public.is_admin(company_id));
grant select, insert, update, delete on public.farms to authenticated;
grant update (farm_id) on public.ponds to authenticated;

do $$ declare f text; begin
  foreach f in array array[
    'public.cost_ensure_farm(uuid)', 'public.cost_on_farm()', 'public.cost_default_farm(uuid)', 'public.ponds_default_farm()',
    'public.cost_ensure_stages(uuid)', 'public.cost_stage(uuid, text)', 'public.cost_ensure_pond(uuid)', 'public.cost_ensure_cycle(uuid)',
    'public.cost_seed_company(uuid)', 'public.cost_fill_erp_codes(uuid)', 'public.cost_centers_path()', 'public.cost_centers_repath()',
    'public.cost_movements_phase()', 'public.cost_on_pond()', 'public.cost_on_cycle()', 'public.cost_on_feeding()', 'public.cost_on_expense()'
  ] loop
    execute format('revoke execute on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke execute on function %s from anon', f); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke execute on function %s from authenticated', f); end if;
  end loop;
end $$;
