-- 0018: descargo de alimento desde la bodega, con el stock leído del ERP.
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0017. No borra datos y se puede repetir.
--
-- - El catálogo y el stock son los del ERP: la app los lee por la conexión de Ajustes (agente),
--   con una consulta fija (empresa, sucursal, bodega). Aquí solo se guarda lo que el ERP no tiene:
--   unidad de stock, kg por saco, costo usado la última vez, stock mínimo y código de barras.
-- - Un descargo (DA-000001) tiene cabecera y líneas. Borrador → Confirmado → Contabilizado; Anulado con motivo.
-- - Confirmar, en una sola transacción: revisa stock (ERP menos lo confirmado que el ERP aún no tiene),
--   crea un registro de alimento ALI por línea (el costo cae solo en la etapa 30 Engorde) y anota la
--   salida en el kardex de la app. Anular hace lo contrario.
-- - Las cabeceras y líneas solo se escriben por las funciones de abajo; cada paso queda en record_history.

-- -------------------------------------------------------------------------------------
-- Ajustes de inventario por empresa
-- -------------------------------------------------------------------------------------
create table if not exists public.inventory_settings (
  company_id        uuid primary key references public.companies(id) on delete cascade,
  connection_id     uuid references public.db_connections(id) on delete set null,
  erp_company       text not null default '1' check (length(trim(erp_company)) between 1 and 20),
  erp_branch        text not null default '1' check (length(trim(erp_branch)) between 1 and 20),
  -- Tope por descargo para el personal de campo; más que eso lo confirma la administración.
  confirm_limit_usd numeric(12,2) check (confirm_limit_usd is null or confirm_limit_usd >= 0),
  updated_at        timestamptz not null default now(),
  updated_by        uuid references auth.users(id) on delete set null default auth.uid()
);

create table if not exists public.warehouses (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies(id) on delete cascade,
  farm_id     uuid references public.farms(id) on delete set null,
  erp_code    text not null check (length(trim(erp_code)) between 1 and 20),
  name        text not null check (length(trim(name)) between 1 and 80),
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (company_id, erp_code)
);

-- Lo que el ERP no dice de cada producto. La clave es el código del ERP.
create table if not exists public.feed_items (
  company_id   uuid not null references public.companies(id) on delete cascade,
  erp_code     text not null,
  unit         text not null default 'saco' check (unit in ('saco', 'kg')),
  kg_per_unit  numeric(8,2) not null default 25 check (kg_per_unit > 0),
  unit_cost    numeric(12,4) check (unit_cost is null or unit_cost >= 0),
  min_stock    numeric(12,2) check (min_stock is null or min_stock >= 0),
  barcode      text,
  updated_at   timestamptz not null default now(),
  primary key (company_id, erp_code)
);
create unique index if not exists feed_items_barcode on public.feed_items(company_id, barcode) where barcode is not null;

-- -------------------------------------------------------------------------------------
-- Descargo: cabecera y líneas
-- -------------------------------------------------------------------------------------
create table if not exists public.feed_issues (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null references public.companies(id) on delete cascade,
  doc_number       int not null,
  date             date not null default current_date,
  warehouse_id     uuid references public.warehouses(id),
  farm_id          uuid references public.farms(id) on delete set null,
  area             text,
  requested_by     uuid references auth.users(id) on delete set null default auth.uid(),
  consumption_type text not null default 'alimentacion' check (consumption_type in ('alimentacion', 'reposicion', 'otro')),
  reference        text,
  notes            text,
  status           text not null default 'borrador' check (status in ('borrador', 'confirmado', 'contabilizado', 'anulado')),
  total            numeric(14,2) not null default 0,
  confirmed_at     timestamptz,
  confirmed_by     uuid references auth.users(id) on delete set null,
  posted_at        timestamptz,
  posted_by        uuid references auth.users(id) on delete set null,
  erp_doc          text,
  voided_at        timestamptz,
  voided_by        uuid references auth.users(id) on delete set null,
  void_reason      text,
  created_at       timestamptz not null default now(),
  created_by       uuid references auth.users(id) on delete set null default auth.uid(),
  updated_at       timestamptz,
  updated_by       uuid references auth.users(id) on delete set null,
  unique (company_id, doc_number),
  constraint feed_issues_void_motivo check (status <> 'anulado' or coalesce(trim(void_reason), '') <> '')
);
create index if not exists feed_issues_company_date on public.feed_issues(company_id, date desc);

create table if not exists public.feed_issue_lines (
  id           uuid primary key default gen_random_uuid(),
  issue_id     uuid not null references public.feed_issues(id) on delete cascade,
  company_id   uuid not null references public.companies(id) on delete cascade,
  line_no      int not null,
  item_code    text not null,
  item_name    text not null,
  unit         text not null default 'saco' check (unit in ('saco', 'kg')),
  kg_per_unit  numeric(8,2) not null default 25 check (kg_per_unit > 0),
  cycle_id     uuid references public.cycles(id),
  -- En un borrador pueden faltar datos; confirmar exige piscina, cantidad y costo.
  qty          numeric(12,3) check (qty is null or qty > 0),
  kg           numeric(12,2) check (kg is null or kg >= 0),
  unit_cost    numeric(12,4) check (unit_cost is null or unit_cost >= 0),
  subtotal     numeric(14,2) generated always as (round(coalesce(qty, 0) * coalesce(unit_cost, 0), 2)) stored,
  feeding_id   uuid references public.feedings(id) on delete set null
);
create index if not exists feed_issue_lines_issue on public.feed_issue_lines(issue_id, line_no);
create index if not exists feed_issue_lines_item on public.feed_issue_lines(company_id, item_code);

-- Kardex de la app: salidas al confirmar y reversos al anular (cantidad en la unidad del ERP).
create table if not exists public.stock_movements (
  id           bigint generated always as identity primary key,
  company_id   uuid not null references public.companies(id) on delete cascade,
  warehouse_id uuid not null references public.warehouses(id),
  item_code    text not null,
  date         date not null,
  kind         text not null check (kind in ('salida', 'reverso')),
  qty          numeric(12,3) not null,
  unit_cost    numeric(12,4),
  issue_id     uuid references public.feed_issues(id) on delete cascade,
  line_id      uuid references public.feed_issue_lines(id) on delete set null,
  created_at   timestamptz not null default now(),
  created_by   uuid references auth.users(id) on delete set null default auth.uid()
);
create index if not exists stock_movements_item on public.stock_movements(company_id, warehouse_id, item_code, created_at desc);

alter table public.feedings add column if not exists issue_line_id uuid references public.feed_issue_lines(id) on delete set null;

-- Historial: nuevas acciones para los descargos.
alter table public.record_history drop constraint if exists record_history_action_check;
alter table public.record_history add constraint record_history_action_check
  check (action in ('editar', 'anular', 'reactivar', 'crear', 'confirmar', 'contabilizar'));

-- -------------------------------------------------------------------------------------
-- Seguridad
-- -------------------------------------------------------------------------------------
alter table public.inventory_settings enable row level security;
alter table public.warehouses         enable row level security;
alter table public.feed_items         enable row level security;
alter table public.feed_issues        enable row level security;
alter table public.feed_issue_lines   enable row level security;
alter table public.stock_movements    enable row level security;

drop policy if exists inventory_settings_select on public.inventory_settings;
drop policy if exists inventory_settings_admin  on public.inventory_settings;
create policy inventory_settings_select on public.inventory_settings for select using (public.is_member(company_id));
create policy inventory_settings_admin  on public.inventory_settings for all using (public.is_admin(company_id)) with check (public.is_admin(company_id));

drop policy if exists warehouses_select on public.warehouses;
drop policy if exists warehouses_admin  on public.warehouses;
create policy warehouses_select on public.warehouses for select using (public.is_member(company_id));
create policy warehouses_admin  on public.warehouses for all using (public.is_admin(company_id)) with check (public.is_admin(company_id));

drop policy if exists feed_items_select on public.feed_items;
drop policy if exists feed_items_admin  on public.feed_items;
create policy feed_items_select on public.feed_items for select using (public.is_member(company_id));
create policy feed_items_admin  on public.feed_items for all using (public.is_admin(company_id)) with check (public.is_admin(company_id));

-- Descargos, líneas y kardex: todos los miembros los ven; se escriben solo por las funciones.
drop policy if exists feed_issues_select on public.feed_issues;
drop policy if exists feed_issue_lines_select on public.feed_issue_lines;
drop policy if exists stock_movements_select on public.stock_movements;
create policy feed_issues_select      on public.feed_issues      for select using (public.is_member(company_id));
create policy feed_issue_lines_select on public.feed_issue_lines for select using (public.is_member(company_id));
create policy stock_movements_select  on public.stock_movements  for select using (public.is_member(company_id));

grant select, insert, update, delete on public.inventory_settings, public.warehouses, public.feed_items to authenticated;
grant select on public.feed_issues, public.feed_issue_lines, public.stock_movements to authenticated;

-- -------------------------------------------------------------------------------------
-- Funciones
-- -------------------------------------------------------------------------------------
create or replace function public.feed_issue_label(n int) returns text
language sql immutable as $$ select 'DA-' || lpad(n::text, 6, '0') $$;

/** 12.500 → 12,5 ; 100.000 → 100 (para los mensajes). */
create or replace function public.fmt_qty(n numeric) returns text
language sql immutable as $$ select coalesce(nullif(replace(rtrim(rtrim(round(n, 3)::text, '0'), '.'), '.', ','), ''), '0') $$;

/** Cabecera y líneas en un solo JSON, para el historial. */
create or replace function public.feed_issue_snapshot(p_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(i) - array['updated_at','updated_by'] || jsonb_build_object('lines', coalesce((
    select jsonb_agg(jsonb_build_object('item_code', l.item_code, 'item_name', l.item_name, 'cycle_id', l.cycle_id,
                                        'qty', l.qty, 'kg', l.kg, 'unit_cost', l.unit_cost, 'subtotal', l.subtotal) order by l.line_no)
      from public.feed_issue_lines l where l.issue_id = i.id), '[]'::jsonb))
  from public.feed_issues i where i.id = p_id
$$;

create or replace function public.feed_issue_log(p_id uuid, p_action text, p_old jsonb, p_new jsonb) returns void
language sql security definer set search_path = public as $$
  insert into public.record_history(company_id, table_name, record_id, doc_number, action, old_data, new_data)
  select i.company_id, 'feed_issues', i.id, i.doc_number, p_action, p_old, p_new from public.feed_issues i where i.id = p_id
$$;

/** Cantidad confirmada en la app que el ERP todavía no descontó (estado Confirmado), por ítem. */
create or replace function public.feed_committed(p_warehouse uuid)
returns table (item_code text, qty numeric)
language sql stable security definer set search_path = public as $$
  select l.item_code, sum(l.qty)
    from public.feed_issue_lines l join public.feed_issues i on i.id = l.issue_id
   where i.warehouse_id = p_warehouse and i.status = 'confirmado' and public.is_member(i.company_id)
   group by l.item_code
$$;

/**
 * Datos de la conexión de inventario para el servidor de la app. Los secretos siguen cifrados:
 * solo el servidor (con CONEXIONES_CLAVE) los descifra.
 */
create or replace function public.inventory_connection(p_company uuid)
returns table (erp_company text, erp_branch text, confirm_limit_usd numeric, mode text, host text, port int, database_name text,
               username text, password_enc text, ssl_mode text, agent_url text, agent_key_enc text,
               cf_access_client_id text, cf_access_secret_enc text)
language sql stable security definer set search_path = public as $$
  select s.erp_company, s.erp_branch, s.confirm_limit_usd, c.mode, c.host, c.port, c.database_name, c.username, c.password_enc,
         c.ssl_mode, c.agent_url, c.agent_key_enc, c.cf_access_client_id, c.cf_access_secret_enc
    from public.inventory_settings s left join public.db_connections c on c.id = s.connection_id
   where s.company_id = p_company and public.is_member(p_company)
$$;

/**
 * Guarda el borrador (crea si no hay id). Reemplaza las líneas. Devuelve id, número y hora.
 * p: { id?, company_id, date, warehouse_id, farm_id, area, consumption_type, reference, notes,
 *      lines: [{ item_code, item_name, unit, kg_per_unit, cycle_id, qty, kg, unit_cost }] }
 */
create or replace function public.save_feed_issue(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  cid uuid := (p->>'company_id')::uuid;
  iid uuid := nullif(p->>'id', '')::uuid;
  hdr public.feed_issues;
  before jsonb;
  after jsonb;
  bad text;
begin
  if cid is null or not public.is_member(cid) then
    raise exception 'No perteneces a esta empresa' using errcode = '42501';
  end if;
  if nullif(p->>'warehouse_id', '') is not null
     and not exists (select 1 from public.warehouses where id = (p->>'warehouse_id')::uuid and company_id = cid) then
    raise exception 'La bodega no es de esta empresa';
  end if;
  select l->>'cycle_id' into bad from jsonb_array_elements(coalesce(p->'lines', '[]')) l
   where nullif(l->>'cycle_id', '') is not null
     and not exists (select 1 from public.cycles c where c.id = (l->>'cycle_id')::uuid and c.company_id = cid)
   limit 1;
  if bad is not null then raise exception 'Una de las piscinas no es de esta empresa'; end if;

  if iid is null then
    insert into public.feed_issues(company_id, doc_number, date, warehouse_id, farm_id, area, consumption_type, reference, notes)
    values (cid, public.next_doc_number(cid, 'feed_issues'), coalesce(nullif(p->>'date', '')::date, current_date),
            nullif(p->>'warehouse_id', '')::uuid, nullif(p->>'farm_id', '')::uuid, nullif(trim(p->>'area'), ''),
            coalesce(nullif(p->>'consumption_type', ''), 'alimentacion'), nullif(trim(p->>'reference'), ''), nullif(trim(p->>'notes'), ''))
    returning * into hdr;
  else
    select * into hdr from public.feed_issues where id = iid and company_id = cid for update;
    if not found then raise exception 'No se encontró el descargo'; end if;
    if hdr.status <> 'borrador' then
      raise exception 'El descargo % ya está %: no se puede cambiar', public.feed_issue_label(hdr.doc_number), hdr.status;
    end if;
    if hdr.created_by is distinct from auth.uid() and not public.is_admin(cid) then
      raise exception 'Solo quien lo creó o la administración puede cambiar este borrador' using errcode = '42501';
    end if;
    before := public.feed_issue_snapshot(iid);
    update public.feed_issues set
      date = coalesce(nullif(p->>'date', '')::date, date), warehouse_id = nullif(p->>'warehouse_id', '')::uuid,
      farm_id = nullif(p->>'farm_id', '')::uuid, area = nullif(trim(p->>'area'), ''),
      consumption_type = coalesce(nullif(p->>'consumption_type', ''), 'alimentacion'),
      reference = nullif(trim(p->>'reference'), ''), notes = nullif(trim(p->>'notes'), ''),
      updated_at = now(), updated_by = auth.uid()
    where id = iid;
    delete from public.feed_issue_lines where issue_id = iid;
  end if;

  insert into public.feed_issue_lines(issue_id, company_id, line_no, item_code, item_name, unit, kg_per_unit, cycle_id, qty, kg, unit_cost)
  select hdr.id, cid, n::int, trim(l->>'item_code'), coalesce(nullif(trim(l->>'item_name'), ''), trim(l->>'item_code')),
         coalesce(nullif(l->>'unit', ''), 'saco'), coalesce(nullif(l->>'kg_per_unit', '')::numeric, 25),
         nullif(l->>'cycle_id', '')::uuid, nullif(l->>'qty', '')::numeric, nullif(l->>'kg', '')::numeric, nullif(l->>'unit_cost', '')::numeric
    from jsonb_array_elements(coalesce(p->'lines', '[]')) with ordinality as x(l, n)
   where coalesce(trim(l->>'item_code'), '') <> '';

  update public.feed_issues set total = coalesce((select sum(subtotal) from public.feed_issue_lines where issue_id = hdr.id), 0)
   where id = hdr.id returning * into hdr;

  after := public.feed_issue_snapshot(hdr.id);
  if iid is null then
    perform public.feed_issue_log(hdr.id, 'crear', null, after);
  elsif (before - 'total') is distinct from (after - 'total') then
    -- El autoguardado no llena el historial: solo se anota si algo cambió.
    perform public.feed_issue_log(hdr.id, 'editar', before, after);
  end if;
  return jsonb_build_object('id', hdr.id, 'doc_number', hdr.doc_number, 'saved_at', now(), 'total', hdr.total);
end $$;

/**
 * Confirma el descargo. p_stock: { "<código>": stock del ERP } leído por el servidor justo antes.
 * Disponible = stock del ERP − lo confirmado en la app que el ERP aún no descontó.
 */
create or replace function public.confirm_feed_issue(p_id uuid, p_stock jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  hdr public.feed_issues;
  lim numeric;
  r record;
  l public.feed_issue_lines;
  fid uuid;
  label text;
  n int;
begin
  select * into hdr from public.feed_issues where id = p_id for update;
  if not found or not public.is_member(hdr.company_id) then raise exception 'No se encontró el descargo'; end if;
  if hdr.status <> 'borrador' then
    raise exception 'El descargo % ya está %', public.feed_issue_label(hdr.doc_number), hdr.status;
  end if;
  label := public.feed_issue_label(hdr.doc_number);

  -- Obligatorios
  if hdr.warehouse_id is null then raise exception 'Elige la bodega de origen'; end if;
  if hdr.date > current_date + 1 then raise exception 'La fecha no puede ser futura'; end if;
  select count(*) into n from public.feed_issue_lines where issue_id = p_id;
  if n = 0 then raise exception 'Agrega al menos una línea'; end if;
  select line_no, item_name into r from public.feed_issue_lines
   where issue_id = p_id and (cycle_id is null or qty is null or coalesce(kg, 0) <= 0 or unit_cost is null)
   order by line_no limit 1;
  if found then raise exception 'Línea % (%): falta piscina, cantidad, kg o costo', r.line_no, r.item_name; end if;
  select l2.line_no, p.name into r from public.feed_issue_lines l2 join public.cycles c on c.id = l2.cycle_id join public.ponds p on p.id = c.pond_id
   where l2.issue_id = p_id and c.closed_at is not null limit 1;
  if found then raise exception 'Línea %: la corrida de % ya está cerrada', r.line_no, r.name; end if;

  -- Período cerrado (0007)
  if not public.cost_period_is_open(hdr.company_id, hdr.date) then
    raise exception 'El mes % está cerrado: usa una fecha de un mes abierto', to_char(hdr.date, 'MM/YYYY');
  end if;

  -- Tope por monto para el personal de campo
  select confirm_limit_usd into lim from public.inventory_settings where company_id = hdr.company_id;
  if lim is not null and hdr.total > lim and not public.is_admin(hdr.company_id) then
    raise exception 'El descargo suma USD % y supera el tope de USD % para campo: queda en borrador para que lo confirme la administración',
      to_char(hdr.total, 'FM999G999G990D00'), to_char(lim, 'FM999G999G990D00');
  end if;

  -- Stock: un descargo a la vez por bodega.
  perform pg_advisory_xact_lock(hashtext('feed_stock:' || hdr.warehouse_id::text));
  for r in
    select x.item_code, x.item_name, x.qty, x.unit,
           (p_stock->>x.item_code)::numeric as erp,
           coalesce((select c.qty from public.feed_committed(hdr.warehouse_id) c where c.item_code = x.item_code), 0) as committed
      from (select item_code, min(item_name) item_name, min(unit) unit, sum(qty) qty
              from public.feed_issue_lines where issue_id = p_id group by item_code) x
  loop
    if r.erp is null then raise exception 'No se pudo leer el stock de % en el ERP', r.item_name; end if;
    if r.qty > r.erp - r.committed + 0.0005 then
      raise exception 'Stock insuficiente de %: pides %, disponible % (ERP % menos % ya confirmado)',
        r.item_name, public.fmt_qty(r.qty), public.fmt_qty(greatest(r.erp - r.committed, 0)),
        public.fmt_qty(r.erp), public.fmt_qty(r.committed);
    end if;
  end loop;

  -- Registros de alimento, kardex y costo recordado.
  for l in select * from public.feed_issue_lines where issue_id = p_id order by line_no loop
    insert into public.feedings(company_id, cycle_id, date, kg, bags, brand, cost, warehouse_doc, notes, issue_line_id)
    values (hdr.company_id, l.cycle_id, hdr.date, l.kg, case when l.unit = 'saco' then l.qty end, l.item_name, l.subtotal,
            label, nullif(concat_ws(' · ', hdr.reference, hdr.notes), ''), l.id)
    returning id into fid;
    update public.feed_issue_lines set feeding_id = fid where id = l.id;
    insert into public.stock_movements(company_id, warehouse_id, item_code, date, kind, qty, unit_cost, issue_id, line_id)
    values (hdr.company_id, hdr.warehouse_id, l.item_code, hdr.date, 'salida', -l.qty, l.unit_cost, p_id, l.id);
    insert into public.feed_items(company_id, erp_code, unit, kg_per_unit, unit_cost)
    values (hdr.company_id, l.item_code, l.unit, l.kg_per_unit, l.unit_cost)
    on conflict (company_id, erp_code) do update set unit_cost = excluded.unit_cost, updated_at = now();
  end loop;

  update public.feed_issues set status = 'confirmado', confirmed_at = now(), confirmed_by = auth.uid() where id = p_id;
  perform public.feed_issue_log(p_id, 'confirmar', jsonb_build_object('status', 'borrador'),
    jsonb_build_object('status', 'confirmado', 'stock_erp', p_stock));
  return jsonb_build_object('id', p_id, 'doc_number', hdr.doc_number, 'lines', n);
end $$;

/** Anula con motivo. Un confirmado (solo administración) anula sus registros de alimento y revierte el kardex. */
create or replace function public.void_feed_issue(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare hdr public.feed_issues; label text;
begin
  select * into hdr from public.feed_issues where id = p_id for update;
  if not found or not public.is_member(hdr.company_id) then raise exception 'No se encontró el descargo'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Escribe el motivo de la anulación'; end if;
  label := public.feed_issue_label(hdr.doc_number);
  if hdr.status = 'borrador' then
    if hdr.created_by is distinct from auth.uid() and not public.is_admin(hdr.company_id) then
      raise exception 'Solo quien lo creó o la administración puede anular este borrador' using errcode = '42501';
    end if;
  elsif hdr.status = 'confirmado' then
    if not public.is_admin(hdr.company_id) then
      raise exception 'Solo la administración puede anular un descargo confirmado' using errcode = '42501';
    end if;
    perform set_config('acui.descargo', '1', true);
    update public.feedings set voided_at = now(), void_reason = 'Descargo ' || label || ' anulado: ' || trim(p_reason)
     where issue_line_id in (select id from public.feed_issue_lines where issue_id = p_id) and voided_at is null;
    perform set_config('acui.descargo', '', true);
    insert into public.stock_movements(company_id, warehouse_id, item_code, date, kind, qty, unit_cost, issue_id, line_id)
    select hdr.company_id, hdr.warehouse_id, item_code, current_date, 'reverso', qty, unit_cost, p_id, id
      from public.feed_issue_lines where issue_id = p_id;
  else
    raise exception 'El descargo % está % y ya no se puede anular aquí', label, hdr.status;
  end if;
  update public.feed_issues set status = 'anulado', voided_at = now(), voided_by = auth.uid(), void_reason = trim(p_reason) where id = p_id;
  perform public.feed_issue_log(p_id, 'anular', jsonb_build_object('status', hdr.status), jsonb_build_object('status', 'anulado', 'void_reason', trim(p_reason)));
end $$;

/** La administración marca el descargo como registrado en el ERP: deja de restarse del stock del ERP. */
create or replace function public.post_feed_issue(p_id uuid, p_erp_doc text) returns void
language plpgsql security definer set search_path = public as $$
declare hdr public.feed_issues;
begin
  select * into hdr from public.feed_issues where id = p_id for update;
  if not found or not public.is_admin(hdr.company_id) then
    raise exception 'Solo la administración puede contabilizar' using errcode = '42501';
  end if;
  if hdr.status <> 'confirmado' then raise exception 'Solo se contabiliza un descargo confirmado'; end if;
  if coalesce(trim(p_erp_doc), '') = '' then raise exception 'Escribe el número del egreso en el ERP'; end if;
  update public.feed_issues set status = 'contabilizado', posted_at = now(), posted_by = auth.uid(), erp_doc = trim(p_erp_doc) where id = p_id;
  perform public.feed_issue_log(p_id, 'contabilizar', jsonb_build_object('status', 'confirmado'), jsonb_build_object('status', 'contabilizado', 'erp_doc', trim(p_erp_doc)));
end $$;

-- El alimento que viene de un descargo se corrige anulando el descargo (así el kardex cuadra).
create or replace function public.feedings_issue_guard() returns trigger
language plpgsql as $$
begin
  if old.issue_line_id is not null and coalesce(current_setting('acui.descargo', true), '') <> '1'
     and (new.kg, new.bags, new.cost, new.cycle_id, new.date, new.voided_at) is distinct from (old.kg, old.bags, old.cost, old.cycle_id, old.date, old.voided_at) then
    raise exception 'Este alimento viene del descargo %: corrígelo anulando el descargo', old.warehouse_doc;
  end if;
  return new;
end $$;
drop trigger if exists feedings_issue_guard on public.feedings;
create trigger feedings_issue_guard before update on public.feedings for each row execute function public.feedings_issue_guard();

revoke all on function public.save_feed_issue(jsonb), public.confirm_feed_issue(uuid, jsonb), public.void_feed_issue(uuid, text),
  public.post_feed_issue(uuid, text), public.inventory_connection(uuid), public.feed_committed(uuid),
  public.feed_issue_snapshot(uuid), public.feed_issue_log(uuid, text, jsonb, jsonb) from public, anon;
grant execute on function public.save_feed_issue(jsonb), public.confirm_feed_issue(uuid, jsonb), public.void_feed_issue(uuid, text),
  public.post_feed_issue(uuid, text), public.inventory_connection(uuid), public.feed_committed(uuid) to authenticated;

notify pgrst, 'reload schema';
