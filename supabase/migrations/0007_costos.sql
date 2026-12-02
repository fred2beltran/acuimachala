-- Control de costos: árbol de centros de costos de n niveles, libro único de
-- costos, prorrateo de costos compartidos, cierre mensual y lotes de asientos
-- para el ERP contable (cualquier ERP: API genérica o archivo CSV/Excel).
--
-- No borra ni cambia datos existentes. Alimentación, gastos y costo de larva
-- siguen registrándose igual; un trigger los copia al libro de costos.
-- Propuesta completa: https://claude.ai/artifact/1uyBHTgqqMku48XuwAJRYa

-- 1. Niveles del árbol (solo nombres; la profundidad es libre) -------------------
create table public.cost_center_levels (
  company_id uuid not null references public.companies(id) on delete cascade,
  depth      int  not null check (depth >= 0),
  name       text not null check (length(trim(name)) > 0),
  primary key (company_id, depth)
);

-- 2. Centros de costos ------------------------------------------------------------
-- path = códigos de la raíz al nodo separados por punto: 'EMP.G1.S2.P07.C202604'.
-- Lo mantiene un trigger; con path like 'EMP.G1.%' se consulta una rama entera.
create table public.cost_centers (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies(id) on delete cascade,
  parent_id   uuid references public.cost_centers(id),
  code        text not null check (code ~ '^[A-Za-z0-9_-]{1,30}$'),
  path        text not null default '',
  depth       int  not null default 0,
  name        text not null check (length(trim(name)) > 0),
  kind        text not null check (kind in ('agrupador','productivo','servicio','administrativo','comun','preparacion')),
  pond_id     uuid references public.ponds(id) on delete set null,
  cycle_id    uuid references public.cycles(id) on delete set null,
  hectares    numeric(10,2) check (hectares > 0),
  erp_code    text,
  valid_from  date not null default current_date,
  valid_to    date,
  created_at  timestamptz not null default now(),
  unique (company_id, path),
  check (valid_to is null or valid_to >= valid_from)
);
create unique index cost_centers_one_root on public.cost_centers(company_id) where parent_id is null;
create unique index cost_centers_cycle on public.cost_centers(cycle_id) where cycle_id is not null;
create unique index cost_centers_pond on public.cost_centers(pond_id, kind) where pond_id is not null;
create index cost_centers_parent on public.cost_centers(parent_id);
create index cost_centers_path on public.cost_centers(company_id, path text_pattern_ops);

-- 3. Elementos de costo (catálogo por empresa) -------------------------------------
create table public.cost_elements (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  code       text not null check (code ~ '^[A-Z0-9_]{1,12}$'),
  name       text not null,
  behavior   text not null check (behavior in ('directo','indirecto','gasto_periodo')),
  sort_order int  not null default 100,
  unique (company_id, code)
);

-- 4. Períodos (mes). Sin fila = abierto. --------------------------------------------
create table public.cost_periods (
  company_id uuid not null references public.companies(id) on delete cascade,
  period     date not null check (extract(day from period) = 1),
  status     text not null default 'abierto' check (status in ('abierto','cerrado','exportado')),
  closed_at  timestamptz,
  closed_by  uuid references auth.users(id) on delete set null,
  primary key (company_id, period)
);

-- 5. Reglas y corridas de prorrateo ------------------------------------------------
create table public.allocation_rules (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null references public.companies(id) on delete cascade,
  name           text not null,
  from_center_id uuid not null references public.cost_centers(id) on delete cascade,
  basis          text not null check (basis in ('hectareas','hectareas_dia','kg_alimento','muestreos','fijo')),
  scope_path     text,          -- rama que recibe (corridas activas bajo este path); null = toda la empresa
  fixed_shares   jsonb,         -- solo basis = 'fijo': {"<cost_center_id>": peso, ...}
  step_order     int  not null default 100,
  valid_from     date not null default date_trunc('month', current_date)::date,
  valid_to       date,
  created_at     timestamptz not null default now(),
  check (basis <> 'fijo' or jsonb_typeof(fixed_shares) = 'object')
);
create index allocation_rules_company on public.allocation_rules(company_id, step_order);

create table public.allocation_runs (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  period     date not null,
  status     text not null default 'aplicado' check (status in ('aplicado','reversado')),
  warnings   text[] not null default '{}',
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);
create index allocation_runs_period on public.allocation_runs(company_id, period);

-- 6. Libro único de costos -----------------------------------------------------------
create table public.cost_movements (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null references public.companies(id) on delete cascade,
  cost_center_id    uuid not null references public.cost_centers(id),
  cost_element_id   uuid not null references public.cost_elements(id),
  date              date not null,
  period            date not null,             -- lo pone el trigger: primer día del mes
  qty               numeric(14,3),
  unit              text,                      -- 'kg', 'millar', 'kWh', 'gal', 'jornal'
  unit_cost         numeric(14,6),
  amount            numeric(14,2) not null,    -- sin IVA recuperable; negativo = salida o reverso
  source_type       text not null check (source_type in ('feeding','stocking','expense','manual','allocation','traspaso')),
  source_id         uuid,
  allocation_run_id uuid references public.allocation_runs(id) on delete cascade,
  document_ref      text,                      -- factura o comprobante
  note              text,
  created_by        uuid references auth.users(id) on delete set null default auth.uid(),
  created_at        timestamptz not null default now()
);
create index cost_movements_center_period on public.cost_movements(cost_center_id, period);
create index cost_movements_company_period on public.cost_movements(company_id, period);
create unique index cost_movements_source on public.cost_movements(source_type, source_id)
  where source_type in ('feeding','stocking','expense');
create index cost_movements_run on public.cost_movements(allocation_run_id) where allocation_run_id is not null;

-- 7. Puente al ERP -------------------------------------------------------------------
-- Plan de cuentas que manda el ERP (opcional: si está vacío no se valida contra él).
create table public.erp_accounts (
  company_id uuid not null references public.companies(id) on delete cascade,
  code       text not null,
  name       text not null,
  postable   boolean not null default true,
  updated_at timestamptz not null default now(),
  primary key (company_id, code)
);

-- Elemento (y opcionalmente tipo de centro) → cuentas del ERP.
-- debit_account: cuenta del centro (activo biológico en proceso, cuenta puente del servicio o gasto).
-- credit_account: contrapartida del consumo (inventario, cuentas por pagar, nómina, depreciación acumulada).
create table public.account_mappings (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references public.companies(id) on delete cascade,
  cost_element_id uuid not null references public.cost_elements(id) on delete cascade,
  center_kind     text check (center_kind in ('productivo','servicio','administrativo','comun','preparacion')),
  debit_account   text,
  credit_account  text
);
create unique index account_mappings_key on public.account_mappings(company_id, cost_element_id, coalesce(center_kind, '*'));

create table public.journal_batches (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references public.companies(id) on delete cascade,
  period          date not null,
  kind            text not null check (kind in ('costos','prorrateo','nic41','cosecha')),
  status          text not null default 'borrador' check (status in ('borrador','aprobado','enviado','contabilizado','error')),
  total_debit     numeric(16,2) not null default 0,
  total_credit    numeric(16,2) not null default 0,
  idempotency_key text not null unique,
  erp_document_id text,
  error           text,
  sent_at         timestamptz,
  posted_at       timestamptz,
  created_by      uuid references auth.users(id) on delete set null default auth.uid(),
  created_at      timestamptz not null default now()
);
create index journal_batches_company on public.journal_batches(company_id, period desc);

create table public.journal_lines (
  id                  uuid primary key default gen_random_uuid(),
  batch_id            uuid not null references public.journal_batches(id) on delete cascade,
  company_id          uuid not null references public.companies(id) on delete cascade,
  line_no             int  not null,
  date                date not null,
  account_code        text,
  cost_center_code    text,                -- erp_code del centro, o su path si no tiene
  debit               numeric(16,2) not null default 0 check (debit >= 0),
  credit              numeric(16,2) not null default 0 check (credit >= 0),
  description         text,
  source_movement_ids uuid[] not null default '{}'
);
create index journal_lines_batch on public.journal_lines(batch_id, line_no);

-- Claves de servicio para que el ERP use la API. Se guarda solo el hash SHA-256.
create table public.erp_api_keys (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null references public.companies(id) on delete cascade,
  name         text not null,
  key_prefix   text not null,
  key_hash     text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  created_by   uuid references auth.users(id) on delete set null default auth.uid(),
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);

-- =====================================================================================
-- Funciones y triggers
-- =====================================================================================

-- Período (primer día del mes) de una fecha.
create or replace function public.cost_period(d date) returns date
language sql immutable as $$ select date_trunc('month', d)::date $$;

create or replace function public.cost_period_is_open(cid uuid, p date) returns boolean
language sql stable security definer set search_path = public as $$
  select not exists (select 1 from public.cost_periods
                     where company_id = cid and period = public.cost_period(p) and status <> 'abierto');
$$;

-- Código válido a partir de un texto libre ('Piscina 7' → 'Piscina_7').
create or replace function public.cost_code(t text) returns text
language sql immutable as $$
  select left(coalesce(nullif(trim(both '_' from regexp_replace(t, '[^A-Za-z0-9-]+', '_', 'g')), ''), 'X'), 24)
$$;

-- Path y profundidad de un centro; misma empresa que el padre; sin ciclos.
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
    if exists (select 1 from public.cost_movements m where m.cost_center_id = new.parent_id) then
      raise exception 'El centro % ya tiene costos registrados; regístralos en un centro hijo antes de dividirlo', par.path;
    end if;
    new.path := par.path || '.' || new.code; new.depth := par.depth + 1;
  end if;
  if new.pond_id is not null and not exists (select 1 from public.ponds where id = new.pond_id and company_id = new.company_id) then
    raise exception 'La piscina no pertenece a la misma empresa';
  end if;
  if new.cycle_id is not null and not exists (select 1 from public.cycles where id = new.cycle_id and company_id = new.company_id) then
    raise exception 'El ciclo no pertenece a la misma empresa';
  end if;
  return new;
end $$;
create trigger cost_centers_path before insert or update of parent_id, code, company_id, pond_id, cycle_id on public.cost_centers
  for each row execute function public.cost_centers_path();

-- Al mover o renombrar un nodo, los descendientes heredan el nuevo path.
create or replace function public.cost_centers_repath() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.path is distinct from old.path then
    update public.cost_centers
      set path = new.path || substr(path, length(old.path) + 1),
          depth = depth + (new.depth - old.depth)
      where company_id = new.company_id and path like old.path || '.%';
  end if;
  return null;
end $$;
-- Sin "of path": el path lo cambia el trigger BEFORE, no la sentencia UPDATE.
create trigger cost_centers_repath after update on public.cost_centers
  for each row execute function public.cost_centers_repath();

-- Reglas del libro: período abierto, centro hoja y no agrupador, misma empresa.
create or replace function public.cost_movements_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare c record;
begin
  if tg_op in ('UPDATE','DELETE') then
    -- Borrado en cascada de la empresa: nada que proteger.
    if not exists (select 1 from public.companies where id = old.company_id) then return old; end if;
    if not public.cost_period_is_open(old.company_id, old.period) then
      raise exception 'El período % está cerrado. Corrige con un movimiento en un período abierto.', to_char(old.period, 'MM/YYYY')
        using errcode = 'P0001';
    end if;
    if tg_op = 'DELETE' then return old; end if;
  end if;
  new.period := public.cost_period(new.date);
  if not public.cost_period_is_open(new.company_id, new.period) then
    raise exception 'El período % está cerrado. Registra el costo en un período abierto.', to_char(new.period, 'MM/YYYY')
      using errcode = 'P0001';
  end if;
  select company_id, kind, path into c from public.cost_centers where id = new.cost_center_id;
  if c.company_id is distinct from new.company_id then raise exception 'El centro de costo es de otra empresa'; end if;
  if c.kind = 'agrupador' or exists (select 1 from public.cost_centers h where h.parent_id = new.cost_center_id) then
    raise exception 'El centro % agrupa a otros; registra el costo en un centro hijo', c.path using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.cost_elements e where e.id = new.cost_element_id and e.company_id = new.company_id) then
    raise exception 'El elemento de costo es de otra empresa';
  end if;
  if new.unit_cost is null and new.qty is not null and new.qty <> 0 then
    new.unit_cost := round(new.amount / new.qty, 6);
  end if;
  return new;
end $$;
create trigger cost_movements_guard before insert or update or delete on public.cost_movements
  for each row execute function public.cost_movements_guard();

-- Configuración inicial de una empresa: niveles, raíz y elementos de costo.
create or replace function public.cost_seed_company(cid uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.cost_center_levels(company_id, depth, name) values
    (cid, 0, 'Empresa'), (cid, 1, 'Piscina'), (cid, 2, 'Corrida')
  on conflict do nothing;
  insert into public.cost_centers(company_id, code, name, kind)
    select cid, 'EMP', c.name, 'agrupador' from public.companies c
    where c.id = cid and not exists (select 1 from public.cost_centers where company_id = cid and parent_id is null);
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

create or replace function public.cost_on_company() returns trigger
language plpgsql security definer set search_path = public as $$
begin perform public.cost_seed_company(new.id); return null; end $$;

create or replace function public.cost_element_id(cid uuid, ecode text) returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.cost_elements where company_id = cid and code = ecode;
$$;

-- Nodo de una piscina (bajo la raíz) y su centro de preparación.
create or replace function public.cost_ensure_pond(pid uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare p record; root uuid; node uuid; c text;
begin
  select * into p from public.ponds where id = pid;
  select id into node from public.cost_centers where pond_id = pid and kind = 'productivo';
  if node is null then
    perform public.cost_seed_company(p.company_id);
    select id into root from public.cost_centers where company_id = p.company_id and parent_id is null;
    c := public.cost_code(p.name);
    if exists (select 1 from public.cost_centers where parent_id = root and code = c) then
      c := left(c, 17) || '-' || left(replace(pid::text, '-', ''), 6);
    end if;
    insert into public.cost_centers(company_id, parent_id, code, name, kind, pond_id, hectares, valid_from)
      values (p.company_id, root, c, 'Piscina ' || p.name, 'productivo', pid, p.hectares, p.created_at::date)
      returning id into node;
  end if;
  if not exists (select 1 from public.cost_centers where pond_id = pid and kind = 'preparacion') then
    insert into public.cost_centers(company_id, parent_id, code, name, kind, pond_id, hectares, valid_from)
      values (p.company_id, node, 'PREP', 'Preparación ' || p.name, 'preparacion', pid, p.hectares, p.created_at::date);
  end if;
  return node;
end $$;

create or replace function public.cost_on_pond() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform public.cost_ensure_pond(new.id);
  elsif new.hectares is distinct from old.hectares or new.name is distinct from old.name then
    update public.cost_centers set hectares = new.hectares where pond_id = new.id;
    update public.cost_centers set name = 'Piscina ' || new.name where pond_id = new.id and kind = 'productivo';
    update public.cost_centers set name = 'Preparación ' || new.name where pond_id = new.id and kind = 'preparacion';
  end if;
  return null;
end $$;

-- Movimiento que refleja un registro de origen (alimentación, siembra, gasto).
create or replace function public.cost_sync_source(
  cid uuid, stype text, sid uuid, center uuid, ecode text, d date,
  q numeric, u text, amt numeric, doc text default null, nt text default null
) returns void
language plpgsql security definer set search_path = public as $$
declare cur record;
begin
  select id, cost_center_id, cost_element_id, date, qty, amount into cur
    from public.cost_movements where source_type = stype and source_id = sid;
  if amt is null or amt = 0 or center is null then
    if cur.id is not null then delete from public.cost_movements where id = cur.id; end if;
    return;
  end if;
  if cur.id is null then
    insert into public.cost_movements(company_id, cost_center_id, cost_element_id, date, qty, unit, amount, source_type, source_id, document_ref, note)
      values (cid, center, public.cost_element_id(cid, ecode), d, q, u, amt, stype, sid, doc, nt);
  elsif (cur.cost_center_id, cur.cost_element_id, cur.date, cur.qty, cur.amount)
        is distinct from (center, public.cost_element_id(cid, ecode), d, q, amt) then
    update public.cost_movements
      set cost_center_id = center, cost_element_id = public.cost_element_id(cid, ecode),
          date = d, qty = q, unit = u, amount = amt, unit_cost = null, note = nt
      where id = cur.id;
  end if;
end $$;

-- Nodo de la corrida (bajo su piscina), costo de larva y traspaso de la preparación.
create or replace function public.cost_ensure_cycle(cyid uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare y record; pond_node uuid; prep uuid; node uuid; c text; n int := 1; e record; d date;
begin
  select cy.*, p.name as pond_name, p.hectares as pond_ha into y
    from public.cycles cy join public.ponds p on p.id = cy.pond_id where cy.id = cyid;
  select id into node from public.cost_centers where cycle_id = cyid;
  if node is not null then return node; end if;
  pond_node := public.cost_ensure_pond(y.pond_id);
  c := 'C' || to_char(y.stocking_date, 'YYYYMM');
  while exists (select 1 from public.cost_centers where parent_id = pond_node and code = c) loop
    n := n + 1; c := 'C' || to_char(y.stocking_date, 'YYYYMM') || '-' || n;
  end loop;
  insert into public.cost_centers(company_id, parent_id, code, name, kind, cycle_id, hectares, valid_from, valid_to)
    values (y.company_id, pond_node, c, 'Corrida ' || y.pond_name || ' ' || to_char(y.stocking_date, 'DD/MM/YYYY'),
            'productivo', cyid, y.pond_ha, y.stocking_date, y.closed_at)
    returning id into node;
  perform public.cost_sync_source(y.company_id, 'stocking', cyid, node, 'LARVA', y.stocking_date,
    y.larvae_stocked / 1000.0, 'millar', y.larvae_cost, null, y.hatchery);
  -- La preparación acumulada de la piscina pasa a la corrida que se siembra.
  select id into prep from public.cost_centers where pond_id = y.pond_id and kind = 'preparacion';
  d := case when public.cost_period_is_open(y.company_id, y.stocking_date) then y.stocking_date else current_date end;
  for e in select cost_element_id, sum(amount) as bal from public.cost_movements
           where cost_center_id = prep group by cost_element_id having sum(amount) <> 0 loop
    insert into public.cost_movements(company_id, cost_center_id, cost_element_id, date, amount, source_type, source_id, note)
      values (y.company_id, prep, e.cost_element_id, d, -e.bal, 'traspaso', cyid, 'Traspaso a la corrida ' || c),
             (y.company_id, node, e.cost_element_id, d,  e.bal, 'traspaso', cyid, 'Preparación de la piscina');
  end loop;
  return node;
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
    where id = node and (valid_from, valid_to) is distinct from (new.stocking_date, new.closed_at);
  perform public.cost_sync_source(new.company_id, 'stocking', new.id, node, 'LARVA', new.stocking_date,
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
  perform public.cost_sync_source(new.company_id, 'feeding', new.id, public.cost_ensure_cycle(new.cycle_id),
    'ALIM', new.date, new.kg, 'kg', new.cost, null, new.brand);
  return null;
end $$;

create or replace function public.cost_expense_element(cat text) returns text
language sql immutable as $$
  select case cat when 'energia' then 'ENERG' when 'insumos' then 'INSUM' when 'mano_obra' then 'MO'
                  when 'combustible' then 'COMB' else 'IND' end
$$;

create or replace function public.cost_on_expense() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.companies where id = old.company_id) then
      perform public.cost_sync_source(old.company_id, 'expense', old.id, null, 'IND', old.date, null, null, 0);
    end if;
    return null;
  end if;
  perform public.cost_sync_source(new.company_id, 'expense', new.id, public.cost_ensure_cycle(new.cycle_id),
    public.cost_expense_element(new.category), new.date, null, null, new.amount, null, new.note);
  return null;
end $$;

-- Prorrateo ------------------------------------------------------------------------
create or replace function public.reverse_allocation(run uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  select * into r from public.allocation_runs where id = run;
  if r.id is null or not public.is_admin(r.company_id) then raise exception 'Solo el administrador puede reversar un prorrateo'; end if;
  if r.status <> 'aplicado' then return; end if;
  delete from public.cost_movements where allocation_run_id = run;
  update public.allocation_runs set status = 'reversado' where id = run;
end $$;

-- Reparte el saldo del período de cada centro origen entre sus destinos, elemento por
-- elemento, en el orden de step_order (método escalonado). Vuelve a correr = reemplaza.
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

  for r in select ar.*, fc.path as from_path, fc.name as from_name from public.allocation_rules ar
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
        select c.id,
          case r.basis
            when 'hectareas' then coalesce(c.hectares, 0)
            when 'hectareas_dia' then coalesce(c.hectares, 0) *
              (least(per_end, coalesce(y.closed_at, per_end)) - greatest(per, y.stocking_date) + 1)
            when 'kg_alimento' then (select coalesce(sum(f.kg), 0) from public.feedings f
                                     where f.cycle_id = y.id and f.date between per and per_end)
            when 'muestreos' then (select count(*) from public.samplings s
                                   where s.cycle_id = y.id and s.date between per and per_end)
          end
        from public.cost_centers c join public.cycles y on y.id = c.cycle_id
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
        warns := warns || format('%s: sin destinos con base %s en el período; el costo quedó en %s', r.name, r.basis, r.from_path);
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

-- Cierre de período ----------------------------------------------------------------
create or replace function public.close_cost_period(cid uuid, p date) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin(cid) then raise exception 'Solo el administrador puede cerrar un período'; end if;
  insert into public.cost_periods(company_id, period, status, closed_at, closed_by)
    values (cid, public.cost_period(p), 'cerrado', now(), auth.uid())
  on conflict (company_id, period) do update
    set status = 'cerrado', closed_at = now(), closed_by = auth.uid()
    where cost_periods.status = 'abierto';
end $$;

create or replace function public.reopen_cost_period(cid uuid, p date) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin(cid) then raise exception 'Solo el administrador puede reabrir un período'; end if;
  if exists (select 1 from public.cost_periods where company_id = cid and period = public.cost_period(p) and status = 'exportado') then
    raise exception 'Este período ya se contabilizó en el ERP. Corrige con un movimiento en un período abierto.' using errcode = 'P0001';
  end if;
  update public.cost_periods set status = 'abierto', closed_at = null, closed_by = null
    where company_id = cid and period = public.cost_period(p);
end $$;

-- Lotes de asientos ------------------------------------------------------------------
-- La app arma las líneas (lib/costos.ts) y las guarda aquí en una sola transacción.
create or replace function public.create_journal_batch(cid uuid, p date, k text, lines jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare bid uuid; per date := public.cost_period(p);
begin
  if not public.is_admin(cid) then raise exception 'Solo el administrador puede generar asientos'; end if;
  if exists (select 1 from public.journal_batches where company_id = cid and period = per and kind = k and status <> 'borrador') then
    raise exception 'Ya hay un lote % aprobado o enviado para %. Devuélvelo a borrador para regenerarlo.', k, to_char(per, 'MM/YYYY')
      using errcode = 'P0001';
  end if;
  delete from public.journal_batches where company_id = cid and period = per and kind = k and status = 'borrador';
  bid := gen_random_uuid();
  insert into public.journal_batches(id, company_id, period, kind, idempotency_key)
    values (bid, cid, per, k, cid || ':' || to_char(per, 'YYYY-MM') || ':' || k || ':' || bid);
  insert into public.journal_lines(batch_id, company_id, line_no, date, account_code, cost_center_code, debit, credit, description, source_movement_ids)
    select bid, cid, l.line_no, l.date, nullif(l.account_code, ''), l.cost_center_code,
           coalesce(l.debit, 0), coalesce(l.credit, 0), l.description, coalesce(l.source_movement_ids, '{}')
    from jsonb_to_recordset(lines) as l(line_no int, date date, account_code text, cost_center_code text,
                                        debit numeric, credit numeric, description text, source_movement_ids uuid[]);
  update public.journal_batches b set
    total_debit = (select coalesce(sum(debit), 0) from public.journal_lines where batch_id = bid),
    total_credit = (select coalesce(sum(credit), 0) from public.journal_lines where batch_id = bid)
    where b.id = bid;
  return bid;
end $$;

create or replace function public.approve_journal_batch(bid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare b record; missing int; unknown text;
begin
  select * into b from public.journal_batches where id = bid;
  if b.id is null or not public.is_admin(b.company_id) then raise exception 'Solo el administrador puede aprobar asientos'; end if;
  if b.status <> 'borrador' then raise exception 'Solo se aprueba un lote en borrador'; end if;
  if b.total_debit <> b.total_credit then
    raise exception 'El lote no cuadra: debe % y haber %', b.total_debit, b.total_credit using errcode = 'P0001';
  end if;
  select count(*) into missing from public.journal_lines where batch_id = bid and account_code is null;
  if missing > 0 then
    raise exception 'Hay % líneas sin cuenta contable. Completa el mapeo de cuentas y regenera el lote.', missing using errcode = 'P0001';
  end if;
  if exists (select 1 from public.erp_accounts where company_id = b.company_id) then
    select string_agg(distinct l.account_code, ', ') into unknown from public.journal_lines l
      where l.batch_id = bid and not exists (select 1 from public.erp_accounts a
        where a.company_id = b.company_id and a.code = l.account_code and a.postable);
    if unknown is not null then
      raise exception 'Estas cuentas no existen en el ERP o no aceptan movimiento: %', unknown using errcode = 'P0001';
    end if;
  end if;
  update public.journal_batches set status = 'aprobado', error = null where id = bid;
end $$;

create or replace function public.reset_journal_batch(bid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare b record;
begin
  select * into b from public.journal_batches where id = bid;
  if b.id is null or not public.is_admin(b.company_id) then raise exception 'Solo el administrador puede cambiar un lote'; end if;
  if b.status = 'contabilizado' then raise exception 'El lote ya se contabilizó en el ERP' using errcode = 'P0001'; end if;
  update public.journal_batches set status = 'borrador', sent_at = null where id = bid;
end $$;

-- Marca el lote como contabilizado (o con error). Lo usa el ERP por la API y el admin
-- cuando importa el archivo a mano. Idempotente: repetir con el mismo número no cambia nada.
create or replace function public.cost_post_batch(bid uuid, doc text, err text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b record;
begin
  select * into b from public.journal_batches where id = bid;
  if b.status = 'contabilizado' then
    if err is null and doc is not distinct from b.erp_document_id then
      return jsonb_build_object('id', bid, 'status', b.status, 'erp_document_id', b.erp_document_id, 'repetido', true);
    end if;
    raise exception 'El lote ya se contabilizó con el documento %', b.erp_document_id using errcode = 'P0001';
  end if;
  if b.status not in ('aprobado','enviado','error') then
    raise exception 'El lote debe estar aprobado antes de contabilizarlo' using errcode = 'P0001';
  end if;
  if err is not null then
    update public.journal_batches set status = 'error', error = left(err, 2000) where id = bid;
    return jsonb_build_object('id', bid, 'status', 'error');
  end if;
  update public.journal_batches set status = 'contabilizado', erp_document_id = doc, posted_at = now(), error = null where id = bid;
  insert into public.cost_periods(company_id, period, status, closed_at)
    values (b.company_id, b.period, 'exportado', now())
  on conflict (company_id, period) do update set status = 'exportado', closed_at = coalesce(cost_periods.closed_at, now());
  return jsonb_build_object('id', bid, 'status', 'contabilizado', 'erp_document_id', doc);
end $$;

create or replace function public.mark_journal_batch_posted(bid uuid, doc text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare cid uuid;
begin
  select company_id into cid from public.journal_batches where id = bid;
  if cid is null or not public.is_admin(cid) then raise exception 'Solo el administrador puede marcar un lote'; end if;
  return public.cost_post_batch(bid, nullif(trim(doc), ''), null);
end $$;

-- Sumas por centro (propias del centro; la app suma las ramas).
create or replace function public.cost_center_sums(cid uuid, p date)
returns table (cost_center_id uuid, period_amount numeric, total_amount numeric)
language sql stable set search_path = public as $$
  select m.cost_center_id,
         coalesce(sum(m.amount) filter (where m.period = public.cost_period(p)), 0),
         coalesce(sum(m.amount) filter (where m.period <= public.cost_period(p)), 0)
  from public.cost_movements m
  where m.company_id = cid
  group by m.cost_center_id;
$$;

-- Sumas por elemento de una rama (path) en el período y acumulado.
create or replace function public.cost_element_sums(cid uuid, branch text, p date)
returns table (cost_element_id uuid, period_amount numeric, total_amount numeric)
language sql stable set search_path = public as $$
  select m.cost_element_id,
         coalesce(sum(m.amount) filter (where m.period = public.cost_period(p)), 0),
         coalesce(sum(m.amount) filter (where m.period <= public.cost_period(p)), 0)
  from public.cost_movements m join public.cost_centers c on c.id = m.cost_center_id
  where m.company_id = cid and (branch is null or c.path = branch or c.path like branch || '.%')
  group by m.cost_element_id;
$$;

-- API para el ERP (se llama con la clave de servicio, sin sesión de usuario) ---------
create or replace function public.erp_company(key_hash text) returns uuid
language plpgsql security definer set search_path = public as $$
declare cid uuid;
begin
  update public.erp_api_keys k set last_used_at = now()
    where k.key_hash = erp_company.key_hash and k.revoked_at is null
    returning company_id into cid;
  if cid is null then raise exception 'Clave de servicio no válida' using errcode = '28000'; end if;
  return cid;
end $$;

create or replace function public.erp_list_batches(key_hash text, p_status text default 'aprobado') returns jsonb
language plpgsql security definer set search_path = public as $$
declare cid uuid := public.erp_company(key_hash); out jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', b.id, 'period', to_char(b.period, 'YYYY-MM'), 'kind', b.kind, 'status', b.status,
      'idempotency_key', b.idempotency_key, 'total_debit', b.total_debit, 'total_credit', b.total_credit,
      'erp_document_id', b.erp_document_id, 'created_at', b.created_at,
      'lines', (select coalesce(jsonb_agg(jsonb_build_object(
          'line_no', l.line_no, 'date', l.date, 'account_code', l.account_code,
          'cost_center_code', l.cost_center_code, 'debit', l.debit, 'credit', l.credit,
          'description', l.description) order by l.line_no), '[]'::jsonb)
        from public.journal_lines l where l.batch_id = b.id)
    ) order by b.period, b.created_at), '[]'::jsonb) into out
  from public.journal_batches b
  where b.company_id = cid and (p_status is null or b.status = p_status);
  update public.journal_batches set sent_at = now()
    where company_id = cid and status = 'aprobado' and (p_status is null or p_status = 'aprobado');
  return out;
end $$;

create or replace function public.erp_ack_batch(key_hash text, p_batch_id uuid, p_idempotency_key text, p_erp_document_id text, p_error text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare cid uuid := public.erp_company(key_hash); b record;
begin
  select * into b from public.journal_batches jb where jb.id = p_batch_id and jb.company_id = cid;
  if b.id is null then raise exception 'Lote no encontrado' using errcode = 'P0002'; end if;
  if b.idempotency_key <> p_idempotency_key then
    raise exception 'La clave de idempotencia no corresponde al lote' using errcode = 'P0001';
  end if;
  return public.cost_post_batch(b.id, nullif(trim(p_erp_document_id), ''), nullif(trim(p_error), ''));
end $$;

create or replace function public.erp_sync_accounts(key_hash text, accounts jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare cid uuid := public.erp_company(key_hash); n int;
begin
  insert into public.erp_accounts(company_id, code, name, postable, updated_at)
    select cid, a.code, coalesce(a.name, a.code), coalesce(a.postable, true), now()
    from jsonb_to_recordset(accounts) as a(code text, name text, postable boolean)
    where nullif(trim(a.code), '') is not null
  on conflict (company_id, code) do update set name = excluded.name, postable = excluded.postable, updated_at = now();
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.erp_cost_centers(key_hash text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare cid uuid := public.erp_company(key_hash); out jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'path', c.path, 'code', c.code, 'name', c.name, 'kind', c.kind, 'depth', c.depth,
    'parent_path', p.path, 'erp_code', c.erp_code, 'hectares', c.hectares,
    'valid_from', c.valid_from, 'valid_to', c.valid_to) order by c.path), '[]'::jsonb) into out
  from public.cost_centers c left join public.cost_centers p on p.id = c.parent_id
  where c.company_id = cid;
  return out;
end $$;

create or replace function public.erp_set_cost_center_codes(key_hash text, centers jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare cid uuid := public.erp_company(key_hash); n int;
begin
  update public.cost_centers c set erp_code = nullif(trim(x.erp_code), '')
    from jsonb_to_recordset(centers) as x(path text, erp_code text)
    where c.company_id = cid and c.path = x.path;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.erp_cycle_cost(key_hash text, p_cycle_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare cid uuid := public.erp_company(key_hash); c record; total numeric; lb numeric; elems jsonb;
begin
  select cc.* into c from public.cost_centers cc where cc.cycle_id = p_cycle_id and cc.company_id = cid;
  if c.id is null then raise exception 'Corrida no encontrada' using errcode = 'P0002'; end if;
  select coalesce(sum(amount), 0) into total from public.cost_movements where cost_center_id = c.id;
  select coalesce(sum(pounds), 0) into lb from public.harvests h where h.cycle_id = p_cycle_id;
  select coalesce(jsonb_agg(jsonb_build_object('code', e.code, 'name', e.name, 'amount', s.amt) order by e.sort_order), '[]'::jsonb)
    into elems
    from (select cost_element_id, sum(amount) amt from public.cost_movements where cost_center_id = c.id group by 1) s
    join public.cost_elements e on e.id = s.cost_element_id;
  return jsonb_build_object('cycle_id', p_cycle_id, 'cost_center_path', c.path, 'erp_code', c.erp_code,
    'total_cost', total, 'harvested_lb', lb, 'cost_per_lb', case when lb > 0 then round(total / lb, 4) end,
    'elements', elems);
end $$;

-- Misma empresa en reglas y mapeos.
create or replace function public.cost_check_refs() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_table_name = 'allocation_rules' then
    if not exists (select 1 from public.cost_centers where id = new.from_center_id and company_id = new.company_id) then
      raise exception 'El centro origen es de otra empresa';
    end if;
  elsif tg_table_name = 'account_mappings' then
    if not exists (select 1 from public.cost_elements where id = new.cost_element_id and company_id = new.company_id) then
      raise exception 'El elemento de costo es de otra empresa';
    end if;
  end if;
  return new;
end $$;
create trigger allocation_rules_refs before insert or update on public.allocation_rules
  for each row execute function public.cost_check_refs();
create trigger account_mappings_refs before insert or update on public.account_mappings
  for each row execute function public.cost_check_refs();

-- =====================================================================================
-- Datos existentes: árbol y libro a partir de piscinas, ciclos, alimentación y gastos.
-- =====================================================================================
do $$ declare r record; begin
  for r in select id from public.companies loop perform public.cost_seed_company(r.id); end loop;
  for r in select id from public.ponds order by created_at loop perform public.cost_ensure_pond(r.id); end loop;
  for r in select id from public.cycles order by stocking_date, created_at loop perform public.cost_ensure_cycle(r.id); end loop;
  for r in select f.*, cc.id as center from public.feedings f join public.cost_centers cc on cc.cycle_id = f.cycle_id loop
    perform public.cost_sync_source(r.company_id, 'feeding', r.id, r.center, 'ALIM', r.date, r.kg, 'kg', r.cost, null, r.brand);
  end loop;
  for r in select x.*, cc.id as center from public.expenses x join public.cost_centers cc on cc.cycle_id = x.cycle_id loop
    perform public.cost_sync_source(r.company_id, 'expense', r.id, r.center, public.cost_expense_element(r.category), r.date, null, null, r.amount, null, r.note);
  end loop;
end $$;

-- Triggers de origen (después del relleno para no duplicar).
create trigger companies_cost_seed after insert on public.companies
  for each row execute function public.cost_on_company();
create trigger ponds_cost after insert or update on public.ponds
  for each row execute function public.cost_on_pond();
create trigger cycles_cost after insert or update or delete on public.cycles
  for each row execute function public.cost_on_cycle();
create trigger feedings_cost after insert or update or delete on public.feedings
  for each row execute function public.cost_on_feeding();
create trigger expenses_cost after insert or update or delete on public.expenses
  for each row execute function public.cost_on_expense();

-- =====================================================================================
-- Seguridad por fila
-- =====================================================================================
alter table public.cost_center_levels enable row level security;
alter table public.cost_centers       enable row level security;
alter table public.cost_elements      enable row level security;
alter table public.cost_periods       enable row level security;
alter table public.allocation_rules   enable row level security;
alter table public.allocation_runs    enable row level security;
alter table public.cost_movements     enable row level security;
alter table public.erp_accounts       enable row level security;
alter table public.account_mappings   enable row level security;
alter table public.journal_batches    enable row level security;
alter table public.journal_lines      enable row level security;
alter table public.erp_api_keys       enable row level security;

-- Los costos los ve y los cambia la administración (el personal de campo no).
create policy levels_admin on public.cost_center_levels for all using (public.is_admin(company_id)) with check (public.is_admin(company_id));
create policy centers_admin on public.cost_centers for all using (public.is_admin(company_id)) with check (public.is_admin(company_id));
create policy elements_admin on public.cost_elements for all using (public.is_admin(company_id)) with check (public.is_admin(company_id));
create policy periods_read on public.cost_periods for select using (public.is_admin(company_id));
create policy rules_admin on public.allocation_rules for all using (public.is_admin(company_id)) with check (public.is_admin(company_id));
create policy runs_read on public.allocation_runs for select using (public.is_admin(company_id));
create policy movements_read on public.cost_movements for select using (public.is_admin(company_id));
-- A mano solo se registran (y corrigen) movimientos manuales; el resto los crea el sistema.
create policy movements_manual_insert on public.cost_movements for insert
  with check (public.is_admin(company_id) and source_type = 'manual');
create policy movements_manual_update on public.cost_movements for update
  using (public.is_admin(company_id) and source_type = 'manual') with check (public.is_admin(company_id) and source_type = 'manual');
create policy movements_manual_delete on public.cost_movements for delete
  using (public.is_admin(company_id) and source_type = 'manual');
create policy erp_accounts_read on public.erp_accounts for select using (public.is_admin(company_id));
create policy mappings_admin on public.account_mappings for all using (public.is_admin(company_id)) with check (public.is_admin(company_id));
create policy batches_read on public.journal_batches for select using (public.is_admin(company_id));
create policy lines_read on public.journal_lines for select using (public.is_admin(company_id));
create policy api_keys_admin on public.erp_api_keys for all using (public.is_admin(company_id)) with check (public.is_admin(company_id));

grant select, insert, update, delete on public.cost_center_levels, public.cost_elements,
  public.allocation_rules, public.account_mappings to authenticated;
grant select, insert, delete on public.cost_centers to authenticated;
grant update (parent_id, code, name, kind, hectares, erp_code, valid_from, valid_to) on public.cost_centers to authenticated;
grant select, insert, delete on public.cost_movements to authenticated;
grant update (cost_center_id, cost_element_id, date, qty, unit, unit_cost, amount, document_ref, note) on public.cost_movements to authenticated;
grant select on public.cost_periods, public.allocation_runs, public.erp_accounts,
  public.journal_batches, public.journal_lines to authenticated;
grant select, insert on public.erp_api_keys to authenticated;
grant update (revoked_at, name) on public.erp_api_keys to authenticated;

grant execute on function public.run_allocation(uuid, date) to authenticated;
grant execute on function public.reverse_allocation(uuid) to authenticated;
grant execute on function public.close_cost_period(uuid, date) to authenticated;
grant execute on function public.reopen_cost_period(uuid, date) to authenticated;
grant execute on function public.create_journal_batch(uuid, date, text, jsonb) to authenticated;
grant execute on function public.approve_journal_batch(uuid) to authenticated;
grant execute on function public.reset_journal_batch(uuid) to authenticated;
grant execute on function public.mark_journal_batch_posted(uuid, text) to authenticated;
grant execute on function public.cost_center_sums(uuid, date) to authenticated;
grant execute on function public.cost_element_sums(uuid, text, date) to authenticated;
grant execute on function public.cost_period(date) to authenticated, anon;

-- Las funciones internas no se llaman desde la app (Supabase da EXECUTE a anon y
-- authenticated por defecto en funciones nuevas: se quita explícitamente).
do $$ declare f text; begin
  foreach f in array array[
    'public.cost_post_batch(uuid, text, text)',
    'public.erp_company(text)',
    'public.cost_sync_source(uuid, text, uuid, uuid, text, date, numeric, text, numeric, text, text)',
    'public.cost_ensure_cycle(uuid)',
    'public.cost_ensure_pond(uuid)',
    'public.cost_seed_company(uuid)',
    'public.cost_element_id(uuid, text)',
    'public.cost_on_company()', 'public.cost_on_pond()', 'public.cost_on_cycle()',
    'public.cost_on_feeding()', 'public.cost_on_expense()', 'public.cost_check_refs()',
    'public.cost_centers_path()', 'public.cost_centers_repath()', 'public.cost_movements_guard()'
  ] loop
    execute format('revoke execute on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke execute on function %s from anon', f); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke execute on function %s from authenticated', f); end if;
  end loop;
end $$;

-- La API del ERP entra sin sesión: la clave de servicio es la que autoriza.
grant execute on function public.erp_list_batches(text, text) to anon, authenticated;
grant execute on function public.erp_ack_batch(text, uuid, text, text, text) to anon, authenticated;
grant execute on function public.erp_sync_accounts(text, jsonb) to anon, authenticated;
grant execute on function public.erp_cost_centers(text) to anon, authenticated;
grant execute on function public.erp_set_cost_center_codes(text, jsonb) to anon, authenticated;
grant execute on function public.erp_cycle_cost(text, uuid) to anon, authenticated;
