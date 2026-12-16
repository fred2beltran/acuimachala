-- 0072_segregacion_rpcs_y_firewall.sql
-- Fase 1 (parte 2): Secuenciales independientes por conexión (AZ- / PL-), triggers del Firewall Lógico Capa 1,
-- replicación automática del árbol de centros de costo a TODAS las conexiones ERP y actualización retrocompatible
-- de las RPCs de inventario, costos, prorrateos, cosechas, NIC 41, diarios y cuadre (segregado + consolidado AZ+PL).

-- =====================================================================
-- 1. Etiquetas con prefijo por conexión (históricos sin prefijo, nuevos AZ-/PL-)
--    y secuenciales independientes (Muestreos y Agua globales sin prefijo)
-- =====================================================================
create or replace function public.format_doc_label(p_prefix text, p_kind_code text, p_num integer)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when nullif(btrim(coalesce(p_prefix, '')), '') is not null
      then upper(btrim(p_prefix)) || '-' || p_kind_code || '-' || lpad(coalesce(p_num, 0)::text, 6, '0')
    else p_kind_code || '-' || lpad(coalesce(p_num, 0)::text, 6, '0')
  end
$$;

drop function if exists public.feed_issue_label(integer);
create or replace function public.feed_issue_label(n integer, p_prefix text default '')
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select public.format_doc_label(p_prefix, 'DA', n)
$$;

drop function if exists public.harvest_label(integer);
create or replace function public.harvest_label(n integer, p_prefix text default '')
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select public.format_doc_label(p_prefix, 'COS', n)
$$;

drop function if exists public.next_doc_number(uuid, text);
create or replace function public.next_doc_number(cid uuid, k text, p_connection uuid default null)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  conn_id uuid;
  n integer;
begin
  -- Muestreos y calidad de agua no tienen aislamiento: contador global único por empresa.
  if k in ('samplings', 'water_readings') then
    insert into public.doc_counters (company_id, connection_id, kind, last_number)
    values (cid, null, k, 1)
    on conflict (company_id, kind) where connection_id is null
    do update set last_number = public.doc_counters.last_number + 1
    returning last_number into n;
    return n;
  end if;

  conn_id := coalesce(p_connection, public.default_connection_id(cid));
  if conn_id is null then
    insert into public.doc_counters (company_id, connection_id, kind, last_number)
    values (cid, null, k, 1)
    on conflict (company_id, kind) where connection_id is null
    do update set last_number = public.doc_counters.last_number + 1
    returning last_number into n;
    return n;
  end if;

  insert into public.doc_counters (company_id, connection_id, kind, last_number)
  values (cid, conn_id, k, 1)
  on conflict (company_id, connection_id, kind) where connection_id is not null
  do update set last_number = public.doc_counters.last_number + 1
  returning last_number into n;
  return n;
end $$;

-- Trigger record_control: genera secuencial independiente por conexión y fija doc_prefix
-- en feedings, harvests y expenses; mantiene secuencial global sin prefijo en samplings y water_readings.
create or replace function public.record_control()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    if tg_table_name in ('feedings', 'harvests', 'expenses') then
      if new.connection_id is null then
        new.connection_id := public.default_connection_id(new.company_id);
      end if;
      if coalesce(btrim(new.doc_prefix), '') = '' and new.connection_id is not null then
        new.doc_prefix := coalesce(public.connection_code(new.connection_id), '');
      end if;
      new.doc_number := public.next_doc_number(new.company_id, tg_table_name, new.connection_id);
    else
      new.doc_number := public.next_doc_number(new.company_id, tg_table_name, null);
    end if;
    new.updated_at := null; new.updated_by := null;
    new.voided_at := null; new.voided_by := null; new.void_reason := null;
    return new;
  end if;

  new.doc_number := old.doc_number;
  new.company_id := old.company_id;
  new.cycle_id := old.cycle_id;
  if tg_table_name in ('feedings', 'harvests', 'expenses') then
    if new.connection_id is distinct from old.connection_id then
      raise exception 'Firewall ERP: no se permite cambiar la conexión de un registro existente' using errcode = '23514';
    end if;
    new.connection_id := old.connection_id;
    new.doc_prefix := old.doc_prefix;
  end if;
  new.created_at := old.created_at;
  new.created_by := old.created_by;
  new.updated_at := now();
  new.updated_by := auth.uid();
  if new.voided_at is not null and old.voided_at is not null then
    new.voided_at := old.voided_at; new.voided_by := old.voided_by;
  elsif new.voided_at is not null and old.voided_at is null then
    new.voided_at := now(); new.voided_by := auth.uid();
  elsif old.voided_at is not null and new.voided_at is null and not public.is_admin(old.company_id) then
    raise exception 'Solo la administración puede reactivar un registro anulado' using errcode = '42501';
  end if;
  return new;
end $$;

-- =====================================================================
-- 2. Firewall Lógico Capa 1 (BD): inmutabilidad y coherencia padre-hijo
--    + clonación automática al crear una nueva conexión en db_connections
-- =====================================================================
create or replace function public.enforce_connection_integrity()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  parent_conn uuid;
begin
  if tg_op = 'UPDATE' then
    if old.connection_id is not null and new.connection_id is distinct from old.connection_id then
      raise exception 'Firewall ERP: no se permite cambiar la conexión de un registro en %', tg_table_name using errcode = '23514';
    end if;
  end if;

  -- Resolver conexión padre según tabla dependiente y rechazar cualquier cruce A <-> B.
  if tg_table_name = 'feed_issues' then
    if new.warehouse_id is not null then
      select connection_id into parent_conn from public.warehouses where id = new.warehouse_id;
      if parent_conn is not null and new.connection_id is not null and new.connection_id <> parent_conn then
        raise exception 'Firewall ERP: la bodega pertenece a otra conexión' using errcode = '23514';
      end if;
      new.connection_id := coalesce(new.connection_id, parent_conn);
    end if;
  elsif tg_table_name = 'feed_issue_lines' then
    select connection_id into parent_conn from public.feed_issues where id = new.issue_id;
  elsif tg_table_name = 'stock_movements' then
    if new.issue_id is not null then
      select connection_id into parent_conn from public.feed_issues where id = new.issue_id;
    elsif new.warehouse_id is not null then
      select connection_id into parent_conn from public.warehouses where id = new.warehouse_id;
    end if;
  elsif tg_table_name = 'harvest_cost_lines' then
    select connection_id into parent_conn from public.harvests where id = new.harvest_id;
  elsif tg_table_name = 'bio_transfer_lines' then
    select connection_id into parent_conn from public.bio_transfers where id = new.transfer_id;
  elsif tg_table_name = 'corrida_ajuste_lineas' then
    select connection_id into parent_conn from public.corrida_ajustes where id = new.ajuste_id;
  elsif tg_table_name in ('prorrateo_fuentes', 'prorrateo_lineas') then
    select connection_id into parent_conn from public.prorrateos where id = new.prorrateo_id;
    if new.issue_line_id is not null then
      if exists (select 1 from public.feed_issue_lines l where l.id = new.issue_line_id and l.connection_id is distinct from parent_conn) then
        raise exception 'Firewall ERP: no se puede prorratear un descargo de otra conexión' using errcode = '23514';
      end if;
    end if;
  elsif tg_table_name = 'valuacion_nic41_lineas' then
    select connection_id into parent_conn from public.valuaciones_nic41 where id = new.valuacion_id;
  elsif tg_table_name = 'accounting_entry_lines' then
    select connection_id into parent_conn from public.accounting_entries where id = new.entry_id;
  elsif tg_table_name = 'erp_inventory_sync' then
    if new.issue_id is not null then
      select connection_id into parent_conn from public.feed_issues where id = new.issue_id;
    elsif new.harvest_id is not null then
      select connection_id into parent_conn from public.harvests where id = new.harvest_id;
    elsif new.cycle_id is not null then
      select larvae_connection_id into parent_conn from public.cycles where id = new.cycle_id;
    end if;
  elsif tg_table_name = 'erp_cost_changes' then
    select connection_id into parent_conn from public.erp_inventory_sync where id = new.sync_id;
  end if;

  if parent_conn is not null then
    if new.connection_id is not null and new.connection_id <> parent_conn then
      raise exception 'Firewall ERP: cruce de conexión bloqueado en %', tg_table_name using errcode = '23514';
    end if;
    new.connection_id := parent_conn;
  end if;

  if new.connection_id is null then
    new.connection_id := public.default_connection_id(new.company_id);
  end if;

  if new.connection_id is not null and not exists (
    select 1 from public.db_connections c where c.id = new.connection_id and c.company_id = new.company_id
  ) then
    raise exception 'Firewall ERP: la conexión no pertenece a esta empresa' using errcode = '23514';
  end if;

  return new;
end $$;

do $$
declare tbl text;
begin
  foreach tbl in array array[
    'feed_issues','feed_issue_lines','stock_movements','harvest_cost_lines',
    'bio_transfers','bio_transfer_lines','corrida_ajustes','corrida_ajuste_lineas',
    'cost_movements','prorrateos','prorrateo_fuentes','prorrateo_lineas',
    'valuaciones_nic41','valuacion_nic41_lineas','accounting_entries','accounting_entry_lines',
    'erp_inventory_sync','erp_cost_changes','erp_journals','erp_cost_center_sync'
  ] loop
    execute format('drop trigger if exists zz_conn_integrity on public.%I', tbl);
    execute format(
      'create trigger zz_conn_integrity before insert or update on public.%I for each row execute function public.enforce_connection_integrity()',
      tbl
    );
  end loop;
end $$;

-- Al crear una nueva conexión en db_connections: genera su code, clona configuración ERP + bodegas + cuentas
-- desde la conexión por defecto, encola todos los centros de costo existentes y da acceso a los admins.
create or replace function public.on_db_connection_before_write()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.code is null or btrim(new.code) = '' then
    new.code := upper(left(coalesce(nullif(regexp_replace(btrim(new.name), '[^A-Za-z0-9]+', '', 'g'), ''), 'ERP'), 12));
  else
    new.code := upper(left(regexp_replace(btrim(new.code), '[^A-Za-z0-9]+', '', 'g'), 12));
  end if;
  if tg_op = 'INSERT' and not exists (select 1 from public.db_connections where company_id = new.company_id) then
    new.is_default := true;
  end if;
  return new;
end $$;

drop trigger if exists db_connections_before_write on public.db_connections;
create trigger db_connections_before_write
  before insert or update on public.db_connections
  for each row execute function public.on_db_connection_before_write();

create or replace function public.on_db_connection_created()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  src_conn uuid;
begin
  src_conn := (
    select id from public.db_connections
     where company_id = new.company_id and id <> new.id
     order by is_default desc, created_at asc
     limit 1
  );

  -- 1. Clonar erp_connection_settings desde la conexión origen (o valores base).
  if src_conn is not null and exists (
    select 1 from public.erp_connection_settings where company_id = new.company_id and connection_id = src_conn
  ) then
    insert into public.erp_connection_settings (
      company_id, connection_id, erp_company, erp_branch, confirm_limit_usd,
      harvest_item_code, harvest_item_code_cola, harvest_warehouse_code,
      transfer_debit_account, transfer_debit_name, transfer_credit_account, transfer_credit_name,
      prorrateo_account, prorrateo_account_name,
      harvest_entero_account, harvest_entero_name, harvest_cola_account, harvest_cola_name,
      animals_account, animals_name, mortality_account, mortality_name, close_account, close_name,
      vr_asset_account, vr_asset_name, vr_gain_account, vr_gain_name, vr_loss_account, vr_loss_name,
      vr_tax_rate, vr_min_weight_g,
      erp_cc_mode, erp_inv_mode, erp_inv_tran, erp_ing_mode, erp_ing_tran,
      erp_asto_mode, erp_asto_tidu, erp_asto_estado, erp_asto_integracion, updated_by
    )
    select
      new.company_id, new.id, erp_company, erp_branch, confirm_limit_usd,
      harvest_item_code, harvest_item_code_cola, harvest_warehouse_code,
      transfer_debit_account, transfer_debit_name, transfer_credit_account, transfer_credit_name,
      prorrateo_account, prorrateo_account_name,
      harvest_entero_account, harvest_entero_name, harvest_cola_account, harvest_cola_name,
      animals_account, animals_name, mortality_account, mortality_name, close_account, close_name,
      vr_asset_account, vr_asset_name, vr_gain_account, vr_gain_name, vr_loss_account, vr_loss_name,
      vr_tax_rate, vr_min_weight_g,
      erp_cc_mode, erp_inv_mode, erp_inv_tran, erp_ing_mode, erp_ing_tran,
      erp_asto_mode, erp_asto_tidu, erp_asto_estado, erp_asto_integracion, auth.uid()
    from public.erp_connection_settings
    where company_id = new.company_id and connection_id = src_conn
    on conflict (company_id, connection_id) do nothing;

    -- Clonar bodegas, cuentas por producto y feed_items.
    insert into public.warehouses (company_id, connection_id, farm_id, erp_code, name, active)
    select company_id, new.id, farm_id, erp_code, name, active
      from public.warehouses
     where company_id = new.company_id and connection_id = src_conn
    on conflict do nothing;

    insert into public.product_accounts (
      company_id, connection_id, product_code, product_name, movement,
      debit_account, debit_name, credit_account, credit_name, prorratea, updated_by
    )
    select company_id, new.id, product_code, product_name, movement,
           debit_account, debit_name, credit_account, credit_name, prorratea, auth.uid()
      from public.product_accounts
     where company_id = new.company_id and connection_id = src_conn
    on conflict do nothing;

    insert into public.feed_items (company_id, connection_id, erp_code, unit, kg_per_unit, unit_cost, min_stock, barcode)
    select company_id, new.id, erp_code, unit, kg_per_unit, unit_cost, min_stock, barcode
      from public.feed_items
     where company_id = new.company_id and connection_id = src_conn
    on conflict do nothing;
  else
    insert into public.erp_connection_settings (company_id, connection_id)
    values (new.company_id, new.id)
    on conflict (company_id, connection_id) do nothing;
  end if;

  -- 2. Encolar todos los centros de costo existentes de la empresa para la nueva conexión.
  insert into public.erp_cost_center_sync (
    company_id, connection_id, cost_center_id, code, parent_code, name, level, movement, start_date, status
  )
  select cc.company_id, new.id, cc.id, r.code, r.parent_code, r.name, r.level, r.movement, r.start_date, 'pendiente'
    from public.cost_centers cc
    cross join lateral public.erp_cc_row(cc) r
   where cc.company_id = new.company_id and r.code is not null
  on conflict (company_id, connection_id, code) do nothing;

  -- 3. Dar acceso automático a los administradores de la empresa.
  insert into public.member_connections (company_id, user_id, connection_id)
  select m.company_id, m.user_id, new.id
    from public.memberships m
   where m.company_id = new.company_id and m.role = 'admin'
  on conflict do nothing;

  return new;
end $$;

drop trigger if exists db_connections_after_insert on public.db_connections;
create trigger db_connections_after_insert
  after insert on public.db_connections
  for each row execute function public.on_db_connection_created();

-- =====================================================================
-- 3. Resumen de conexiones por usuario y conexión de inventario ERP
-- =====================================================================
drop function if exists public.erp_connections_summary(uuid);
create or replace function public.erp_connections_summary(p_company uuid)
returns table(
  id uuid,
  name text,
  code text,
  database_name text,
  host text,
  port integer,
  last_test_ok boolean,
  is_active boolean,
  is_default boolean,
  is_user_default boolean
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with me as (
    select m.default_connection_id, m.role
      from public.memberships m
     where m.company_id = p_company and m.user_id = auth.uid()
     limit 1
  ),
  def as (
    select coalesce((select default_connection_id from me), public.default_connection_id(p_company)) as conn_id
  )
  select c.id,
         c.name,
         coalesce(nullif(btrim(c.code), ''), upper(left(regexp_replace(btrim(c.name), '[^A-Za-z0-9]+', '', 'g'), 12))) as code,
         c.database_name,
         c.host,
         c.port,
         c.last_test_ok,
         coalesce(c.id = (select conn_id from def), false) as is_active,
         c.is_default,
         coalesce(c.id = (select conn_id from def), false) as is_user_default
    from public.db_connections c
   where c.company_id = p_company
     and public.is_member(p_company)
     and public.user_has_connection(p_company, c.id, auth.uid())
   order by c.is_default desc, c.created_at asc, c.name asc
$$;

revoke all on function public.erp_connections_summary(uuid) from public, anon;
grant execute on function public.erp_connections_summary(uuid) to authenticated;

drop function if exists public.inventory_connection(uuid);
create or replace function public.inventory_connection(p_company uuid, p_connection uuid default null)
returns table(
  erp_company text,
  erp_branch text,
  confirm_limit_usd numeric,
  mode text,
  host text,
  port integer,
  database_name text,
  username text,
  password_enc text,
  ssl_mode text,
  agent_url text,
  agent_key_enc text,
  cf_access_client_id text,
  cf_access_secret_enc text,
  connection_id uuid,
  connection_code text
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with target as (
    select coalesce(p_connection, public.default_connection_id(p_company)) as cid
  )
  select coalesce(s.erp_company, '1'),
         coalesce(s.erp_branch, '1'),
         s.confirm_limit_usd,
         c.mode,
         c.host,
         c.port,
         c.database_name,
         c.username,
         c.password_enc,
         c.ssl_mode,
         c.agent_url,
         c.agent_key_enc,
         c.cf_access_client_id,
         c.cf_access_secret_enc,
         c.id as connection_id,
         public.connection_code(c.id) as connection_code
    from target t
    join public.db_connections c on c.id = t.cid and c.company_id = p_company
    left join public.erp_connection_settings s on s.company_id = p_company and s.connection_id = c.id
   where public.is_member(p_company)
     and public.user_has_connection(p_company, c.id, auth.uid())
$$;

revoke all on function public.inventory_connection(uuid, uuid) from public, anon;
grant execute on function public.inventory_connection(uuid, uuid) to authenticated;

-- =====================================================================
-- 4. Árbol de centros de costo compartido -> encolamiento en TODAS las conexiones ERP
-- =====================================================================
create or replace function public.erp_cc_queue(cc cost_centers)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r record;
  ced text;
  conn record;
begin
  select * into r from public.erp_cc_row(cc);
  delete from public.erp_cost_center_sync s
   where s.cost_center_id = cc.id
     and s.status in ('pendiente', 'error', 'anulado')
     and s.code is distinct from r.code;
  if r.code is null then return; end if;

  select m.cedula into ced
    from public.memberships m
   where m.company_id = cc.company_id and m.user_id = auth.uid();

  -- Al crear/actualizar cualquier nivel del árbol (camaronera, piscina, corrida, etapa, 901-905),
  -- se encola automáticamente en TODAS las conexiones ERP de la empresa (AZ y PL).
  for conn in
    select id from public.db_connections where company_id = cc.company_id order by is_default desc, created_at asc
  loop
    insert into public.erp_cost_center_sync as s (
      company_id, connection_id, cost_center_id, code, parent_code, name, level, movement, start_date, created_cedula
    )
    values (cc.company_id, conn.id, cc.id, r.code, r.parent_code, r.name, r.level, r.movement, r.start_date, ced)
    on conflict (company_id, connection_id, code) do update
       set cost_center_id = excluded.cost_center_id,
           parent_code = case when s.status in ('pendiente', 'error', 'anulado') then excluded.parent_code else s.parent_code end,
           name        = case when s.status in ('pendiente', 'error', 'anulado') then excluded.name else s.name end,
           level       = case when s.status in ('pendiente', 'error', 'anulado') then excluded.level else s.level end,
           movement    = case when s.status in ('pendiente', 'error', 'anulado') then excluded.movement else s.movement end,
           start_date  = case when s.status in ('pendiente', 'error', 'anulado') then excluded.start_date else s.start_date end,
           created_cedula = coalesce(s.created_cedula, excluded.created_cedula),
           status  = case when s.status = 'anulado' then 'pendiente' else s.status end,
           message = case when s.status = 'anulado' then null else s.message end;
  end loop;
end $$;

drop function if exists public.erp_cc_pending(uuid);
create or replace function public.erp_cc_pending(p_company uuid, p_connection uuid default null)
returns setof erp_cost_center_sync
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select s.*
    from public.erp_cost_center_sync s
   where s.company_id = p_company
     and s.connection_id = coalesce(p_connection, public.default_connection_id(p_company))
     and public.is_member(p_company)
     and public.user_has_connection(p_company, s.connection_id, auth.uid())
     and s.status in ('pendiente', 'error')
   order by s.level, s.code
$$;

drop function if exists public.erp_cc_result(uuid, jsonb);
create or replace function public.erp_cc_result(p_company uuid, p_results jsonb, p_connection uuid default null)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  n int;
  conn_id uuid := coalesce(p_connection, public.default_connection_id(p_company));
begin
  if not public.is_member(p_company) or not public.user_has_connection(p_company, conn_id, auth.uid()) then
    raise exception 'Sin acceso a esta conexión de la empresa' using errcode = '42501';
  end if;
  update public.erp_cost_center_sync s
     set status = r.estado,
         message = left(r.mensaje, 300),
         erp_order = coalesce(r.orden, s.erp_order),
         attempts = s.attempts + 1,
         last_try_at = now(),
         sent_at = case when r.estado = 'enviado' then now() else s.sent_at end,
         sent_by = case when r.estado = 'enviado' then auth.uid() else s.sent_by end
    from jsonb_to_recordset(p_results) as r(codigo text, estado text, mensaje text, orden int)
   where s.company_id = p_company
     and s.connection_id = conn_id
     and s.code = r.codigo
     and s.status in ('pendiente', 'error')
     and r.estado in ('enviado', 'existia', 'conflicto', 'error');
  get diagnostics n = row_count;
  return n;
end $$;

drop function if exists public.erp_cc_failed(uuid, text);
create or replace function public.erp_cc_failed(p_company uuid, p_message text, p_connection uuid default null)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  n int;
  conn_id uuid := coalesce(p_connection, public.default_connection_id(p_company));
begin
  if not public.is_member(p_company) or not public.user_has_connection(p_company, conn_id, auth.uid()) then
    raise exception 'Sin acceso a esta conexión de la empresa' using errcode = '42501';
  end if;
  update public.erp_cost_center_sync
     set status = 'error', message = left(p_message, 300), attempts = attempts + 1, last_try_at = now()
   where company_id = p_company and connection_id = conn_id and status in ('pendiente', 'error');
  get diagnostics n = row_count;
  return n;
end $$;

-- =====================================================================
-- 5. Catálogos de cuentas y períodos contables por conexión
-- =====================================================================
drop function if exists public.product_account_for(uuid, text, text);
create or replace function public.product_account_for(cid uuid, code text, mov text, p_connection uuid default null)
returns product_accounts
language sql
stable
set search_path = public, pg_temp
as $$
  select a.*
    from public.product_accounts a
   where a.company_id = cid
     and a.connection_id = coalesce(p_connection, public.default_connection_id(cid))
     and a.product_code = btrim(code)
     and a.movement in (mov, 'todos')
   order by (a.movement = mov) desc
   limit 1
$$;

drop function if exists public.import_product_accounts(uuid, jsonb, boolean);
create or replace function public.import_product_accounts(cid uuid, rows jsonb, replace_all boolean default false, p_connection uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  conn_id uuid := coalesce(p_connection, public.default_connection_id(cid));
  n_new int; n_upd int; n_del int := 0;
begin
  if not public.is_admin(cid) or not public.user_has_connection(cid, conn_id, auth.uid()) then
    raise exception 'Solo la administración con acceso a esta conexión puede cargar cuentas contables' using errcode = '42501';
  end if;
  drop table if exists _pa;
  create temp table _pa on commit drop as
    select btrim(r.product_code) as product_code, nullif(btrim(r.product_name), '') as product_name,
           coalesce(nullif(r.movement, ''), 'todos') as movement,
           btrim(r.debit_account) as debit_account, nullif(btrim(r.debit_name), '') as debit_name,
           btrim(r.credit_account) as credit_account, nullif(btrim(r.credit_name), '') as credit_name,
           r.prorratea
    from jsonb_to_recordset(rows) as r(product_code text, product_name text, movement text,
                                       debit_account text, debit_name text, credit_account text, credit_name text,
                                       prorratea boolean);
  select count(*) into n_new from _pa t
   where not exists (
     select 1 from public.product_accounts a
      where a.company_id = cid and a.connection_id = conn_id and a.product_code = t.product_code and a.movement = t.movement
   );
  n_upd := (select count(*) from _pa) - n_new;
  if replace_all then
    delete from public.product_accounts a
     where a.company_id = cid and a.connection_id = conn_id
       and not exists (select 1 from _pa t where t.product_code = a.product_code and t.movement = a.movement);
    get diagnostics n_del = row_count;
  end if;
  update public.product_accounts a set
      product_name = coalesce(t.product_name, a.product_name),
      debit_account = t.debit_account, debit_name = t.debit_name,
      credit_account = t.credit_account, credit_name = t.credit_name,
      prorratea = coalesce(t.prorratea, a.prorratea),
      updated_at = now(), updated_by = auth.uid()
    from _pa t
   where a.company_id = cid and a.connection_id = conn_id and a.product_code = t.product_code and a.movement = t.movement;
  insert into public.product_accounts (
    company_id, connection_id, product_code, product_name, movement,
    debit_account, debit_name, credit_account, credit_name, prorratea
  )
    select cid, conn_id, t.product_code, t.product_name, t.movement,
           t.debit_account, t.debit_name, t.credit_account, t.credit_name, coalesce(t.prorratea, false)
      from _pa t
     where not exists (
       select 1 from public.product_accounts a
        where a.company_id = cid and a.connection_id = conn_id and a.product_code = t.product_code and a.movement = t.movement
     );
  return jsonb_build_object('nuevas', n_new, 'actualizadas', n_upd, 'borradas', n_del);
end $$;

drop function if exists public.harvest_accounts(uuid);
create or replace function public.harvest_accounts(cid uuid, p_connection uuid default null)
returns table(entero text, entero_name text, cola text, cola_name text, animals text, animals_name text, mortality text, mortality_name text, close text, close_name text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(nullif(trim(s.harvest_entero_account), ''), '1.1.07.01.001'), coalesce(s.harvest_entero_name, 'CAMARÓN ENTERO COSECHADO'),
         coalesce(nullif(trim(s.harvest_cola_account), ''), '1.1.07.01.002'),   coalesce(s.harvest_cola_name, 'CAMARÓN COLA COSECHADO'),
         coalesce(nullif(trim(s.animals_account), ''), '1.2.03.01.001'),        coalesce(s.animals_name, 'ANIMALES VIVOS EN CRECIMIENTO'),
         coalesce(nullif(trim(s.mortality_account), ''), '5.1.03.01.001'),      coalesce(s.mortality_name, 'CAPACIDAD NO UTILIZADA Y MORTALIDAD ANORMAL'),
         case when s.company_id is null then '5.1.01.01.001' else nullif(trim(s.close_account), '') end,
         coalesce(s.close_name, case when s.company_id is null then 'COSTO DE VENTAS CAMARÓN ENTERO' end)
    from (select 1) one
    left join public.erp_connection_settings s
      on s.company_id = cid
     and s.connection_id = coalesce(p_connection, public.default_connection_id(cid))
$$;

drop function if exists public.vr_accounts(uuid);
create or replace function public.vr_accounts(cid uuid, p_connection uuid default null)
returns table(asset text, asset_name text, gain text, gain_name text, loss text, loss_name text, tax_rate numeric, min_weight_g numeric)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    coalesce(nullif(trim(s.vr_asset_account), ''), '1.2.03.01.002'),
    coalesce(nullif(trim(s.vr_asset_name), ''), 'ACTIVO BIOLÓGICO - AJUSTE VALOR RAZONABLE (NIC 41)'),
    coalesce(nullif(trim(s.vr_gain_account), ''), '4.1.04.01.001'),
    coalesce(nullif(trim(s.vr_gain_name), ''), 'GANANCIA POR AJUSTE DE ACTIVOS BIOLÓGICOS (NIC 41)'),
    coalesce(nullif(trim(s.vr_loss_account), ''), '5.1.03.02.001'),
    coalesce(nullif(trim(s.vr_loss_name), ''), 'PÉRDIDA POR AJUSTE DE ACTIVOS BIOLÓGICOS (NIC 41)'),
    coalesce(s.vr_tax_rate, 25.00),
    coalesce(s.vr_min_weight_g, 5.00)
  from (select 1) x
  left join public.erp_connection_settings s
    on s.company_id = cid
   and s.connection_id = coalesce(p_connection, public.default_connection_id(cid))
$$;

-- Períodos contables independientes por conexión
drop function if exists public.cost_period_is_open(uuid, date);
create or replace function public.cost_period_is_open(cid uuid, p date, p_connection uuid default null)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select not exists (
    select 1 from public.cost_periods
     where company_id = cid
       and connection_id = coalesce(p_connection, public.default_connection_id(cid))
       and period = public.cost_period(p)
       and status <> 'abierto'
  );
$$;

drop function if exists public.close_cost_period(uuid, date);
create or replace function public.close_cost_period(cid uuid, p date, p_connection uuid default null)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare conn_id uuid := coalesce(p_connection, public.default_connection_id(cid));
begin
  if not public.is_admin(cid) or not public.user_has_connection(cid, conn_id, auth.uid()) then
    raise exception 'Solo el administrador puede cerrar un período';
  end if;
  insert into public.cost_periods(company_id, connection_id, period, status, closed_at, closed_by)
    values (cid, conn_id, public.cost_period(p), 'cerrado', now(), auth.uid())
  on conflict (company_id, connection_id, period) do update
    set status = 'cerrado', closed_at = now(), closed_by = auth.uid()
    where cost_periods.status = 'abierto';
end $$;

drop function if exists public.reopen_cost_period(uuid, date);
create or replace function public.reopen_cost_period(cid uuid, p date, p_connection uuid default null)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare conn_id uuid := coalesce(p_connection, public.default_connection_id(cid));
begin
  if not public.is_admin(cid) or not public.user_has_connection(cid, conn_id, auth.uid()) then
    raise exception 'Solo el administrador puede reabrir un período';
  end if;
  if exists (
    select 1 from public.cost_periods
     where company_id = cid and connection_id = conn_id and period = public.cost_period(p) and status = 'exportado'
  ) then
    raise exception 'Este período ya se contabilizó en el ERP. Corrige con un movimiento en un período abierto.' using errcode = 'P0001';
  end if;
  update public.cost_periods set status = 'abierto', closed_at = null, closed_by = null
   where company_id = cid and connection_id = conn_id and period = public.cost_period(p);
end $$;

-- =====================================================================
-- 6. Bodega, Descargos e Inventario ERP (con Firewall Lógico y prefijo AZ-/PL-)
-- =====================================================================
drop function if exists public.cost_sync_source(uuid, text, uuid, uuid, text, date, numeric, text, numeric, text, text);
create or replace function public.cost_sync_source(
  cid uuid, stype text, sid uuid, center uuid, ecode text, d date,
  q numeric, u text, amt numeric, doc text default null, nt text default null,
  p_connection uuid default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  cur record;
  conn_id uuid := coalesce(p_connection, public.default_connection_id(cid));
begin
  select id, cost_center_id, cost_element_id, date, qty, amount, connection_id into cur
    from public.cost_movements where source_type = stype and source_id = sid;
  if amt is null or amt = 0 or center is null then
    if cur.id is not null then delete from public.cost_movements where id = cur.id; end if;
    return;
  end if;
  if cur.id is null then
    insert into public.cost_movements(company_id, connection_id, cost_center_id, cost_element_id, date, qty, unit, amount, source_type, source_id, document_ref, note)
      values (cid, conn_id, center, public.cost_element_id(cid, ecode), d, q, u, amt, stype, sid, doc, nt);
  elsif (cur.cost_center_id, cur.cost_element_id, cur.date, cur.qty, cur.amount)
        is distinct from (center, public.cost_element_id(cid, ecode), d, q, amt) then
    update public.cost_movements
      set cost_center_id = center, cost_element_id = public.cost_element_id(cid, ecode),
          date = d, qty = q, unit = u, amount = amt, unit_cost = null, note = nt
      where id = cur.id;
  end if;
end $$;

create or replace function public.cost_on_cycle()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare node uuid;
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.companies where id = old.company_id) then
      perform public.cost_sync_source(old.company_id, 'stocking', old.id, null, 'LARVA', old.stocking_date, null, null, 0, null, null, old.larvae_connection_id);
    end if;
    return null;
  end if;
  if tg_op = 'INSERT' then perform public.cost_ensure_cycle(new.id); return null; end if;
  node := public.cost_ensure_cycle(new.id);
  update public.cost_centers set valid_from = new.start_date, valid_to = new.closed_at
    where (id = node or parent_id = node) and (valid_from, valid_to) is distinct from (new.start_date, new.closed_at);
  perform public.cost_sync_source(new.company_id, 'stocking', new.id,
    case when new.stocking_date is not null then public.cost_stage(new.id, '20') end, 'LARVA', new.stocking_date,
    new.larvae_stocked / 1000.0, 'millar', new.larvae_cost, null, new.hatchery, new.larvae_connection_id);
  return null;
end $$;

create or replace function public.cost_on_feeding()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.companies where id = old.company_id) then
      perform public.cost_sync_source(old.company_id, 'feeding', old.id, null, 'ALIM', old.date, null, null, 0, null, null, old.connection_id);
    end if;
    return null;
  end if;
  perform public.cost_sync_source(new.company_id, 'feeding', new.id, public.cost_stage(new.cycle_id, '30'),
    'ALIM', new.date, new.kg, 'kg', case when new.voided_at is null then new.cost else 0 end,
    case when new.doc_number is not null then public.format_doc_label(new.doc_prefix, 'ALI', new.doc_number) end,
    new.brand, new.connection_id);
  return null;
end $$;

create or replace function public.cost_on_expense()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare stage text; sown date;
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.companies where id = old.company_id) then
      perform public.cost_sync_source(old.company_id, 'expense', old.id, null, 'IND', old.date, null, null, 0, null, null, old.connection_id);
    end if;
    return null;
  end if;
  stage := new.phase_code;
  if stage is null then
    select stocking_date into sown from public.cycles where id = new.cycle_id;
    stage := case when sown is not null and new.date < sown then '10' else '30' end;
  end if;
  perform public.cost_sync_source(new.company_id, 'expense', new.id, public.cost_stage(new.cycle_id, stage),
    public.cost_expense_element(new.category), new.date, new.quantity, new.unit,
    case when new.voided_at is null then new.amount else 0 end,
    coalesce(nullif(trim(new.invoice_number), ''), case when new.doc_number is not null then public.format_doc_label(new.doc_prefix, 'GAS', new.doc_number) end),
    coalesce(new.note, new.supplier), new.connection_id);
  return null;
end $$;

create or replace function public.cost_on_feed_issue_void()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare l record;
begin
  if new.status = 'anulado' and old.status is distinct from 'anulado' then
    for l in select id from public.feed_issue_lines where issue_id = new.id and kind = 'insumo' loop
      perform public.cost_sync_source(new.company_id, 'insumo', l.id, null, 'INSUM', new.date, null, null, 0, null, null, new.connection_id);
    end loop;
  end if;
  return null;
end $$;

create or replace function public.save_feed_issue(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  cid uuid := (p->>'company_id')::uuid;
  iid uuid := nullif(p->>'id', '')::uuid;
  conn_id uuid := coalesce(nullif(p->>'connection_id', '')::uuid, public.default_connection_id(cid));
  pfx text;
  hdr public.feed_issues;
  before jsonb;
  after jsonb;
  bad text;
  ckey uuid := nullif(p->>'client_id', '')::uuid;
begin
  if iid is null and ckey is not null and exists (select 1 from public.feed_issues where id = ckey) then iid := ckey; end if;
  if cid is null or not public.is_member(cid) then
    raise exception 'No perteneces a esta empresa' using errcode = '42501';
  end if;
  if conn_id is null or not public.user_has_connection(cid, conn_id, auth.uid()) then
    raise exception 'Sin acceso a la conexión ERP seleccionada' using errcode = '42501';
  end if;
  if nullif(p->>'warehouse_id', '') is not null
     and not exists (select 1 from public.warehouses where id = (p->>'warehouse_id')::uuid and company_id = cid and connection_id = conn_id) then
    raise exception 'Firewall ERP: la bodega seleccionada pertenece a otra conexión';
  end if;
  select l->>'cycle_id' into bad from jsonb_array_elements(coalesce(p->'lines', '[]')) l
   where nullif(l->>'cycle_id', '') is not null
     and not exists (select 1 from public.cycles c where c.id = (l->>'cycle_id')::uuid and c.company_id = cid)
   limit 1;
  if bad is not null then raise exception 'Una de las piscinas no es de esta empresa'; end if;

  if iid is null then
    pfx := coalesce(public.connection_code(conn_id), '');
    insert into public.feed_issues(
      id, company_id, connection_id, doc_prefix, doc_number, date, warehouse_id, farm_id, area, consumption_type, reference, notes
    )
    values (
      coalesce(ckey, gen_random_uuid()), cid, conn_id, pfx,
      public.next_doc_number(cid, 'feed_issues', conn_id),
      coalesce(nullif(p->>'date', '')::date, current_date),
      nullif(p->>'warehouse_id', '')::uuid, nullif(p->>'farm_id', '')::uuid, nullif(trim(p->>'area'), ''),
      coalesce(nullif(p->>'consumption_type', ''), 'alimentacion'), nullif(trim(p->>'reference'), ''), nullif(trim(p->>'notes'), '')
    )
    returning * into hdr;
  else
    select * into hdr from public.feed_issues where id = iid and company_id = cid for update;
    if not found then raise exception 'No se encontró el descargo'; end if;
    if hdr.connection_id is distinct from conn_id then
      perform public.log_erp_firewall_violation(cid, 'bodega', 'save_feed_issue', 'feed_issues', hdr.id, hdr.connection_id, conn_id, conn_id, 'Intento de editar un descargo desde otra conexión');
      raise exception 'Firewall ERP: este descargo pertenece a otra conexión y no puede modificarse aquí' using errcode = '23514';
    end if;
    if hdr.status <> 'borrador' then
      raise exception 'El descargo % ya está %: no se puede cambiar', public.feed_issue_label(hdr.doc_number, hdr.doc_prefix), hdr.status;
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

  insert into public.feed_issue_lines(
    issue_id, company_id, connection_id, line_no, item_code, item_name, unit, unit_name, kg_per_unit, cycle_id, phase_code, qty, kg, unit_cost, kind
  )
  select hdr.id, cid, hdr.connection_id, n::int, trim(l->>'item_code'), coalesce(nullif(trim(l->>'item_name'), ''), trim(l->>'item_code')),
         coalesce(nullif(l->>'unit', ''), 'saco'), nullif(trim(l->>'unit_name'), ''), coalesce(nullif(l->>'kg_per_unit', '')::numeric, 25),
         nullif(l->>'cycle_id', '')::uuid, coalesce(nullif(trim(l->>'phase_code'), ''), '30'), nullif(l->>'qty', '')::numeric,
         case when l->>'kind' = 'insumo' then null else nullif(l->>'kg', '')::numeric end, nullif(l->>'unit_cost', '')::numeric,
         case when l->>'kind' = 'insumo' then 'insumo' else 'alimento' end
    from jsonb_array_elements(coalesce(p->'lines', '[]')) with ordinality as x(l, n)
   where coalesce(trim(l->>'item_code'), '') <> '';

  update public.feed_issues set total = coalesce((select sum(subtotal) from public.feed_issue_lines where issue_id = hdr.id), 0)
   where id = hdr.id returning * into hdr;

  after := public.feed_issue_snapshot(hdr.id);
  if iid is null then
    perform public.feed_issue_log(hdr.id, 'crear', null, after);
  elsif (before - 'total') is distinct from (after - 'total') then
    perform public.feed_issue_log(hdr.id, 'editar', before, after);
  end if;
  return jsonb_build_object('id', hdr.id, 'doc_number', hdr.doc_number, 'doc_prefix', hdr.doc_prefix, 'connection_id', hdr.connection_id, 'saved_at', now(), 'total', hdr.total);
end $$;

create or replace function public.confirm_feed_issue(p_id uuid, p_stock jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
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
  if not found or not public.is_member(hdr.company_id) or not public.user_has_connection(hdr.company_id, hdr.connection_id, auth.uid()) then
    raise exception 'No se encontró el descargo';
  end if;
  label := public.feed_issue_label(hdr.doc_number, hdr.doc_prefix);
  if hdr.status <> 'borrador' then
    raise exception 'El descargo % ya está %', label, hdr.status;
  end if;

  if hdr.warehouse_id is null then raise exception 'Elige la bodega de origen'; end if;
  if hdr.date > current_date + 1 then raise exception 'La fecha no puede ser futura'; end if;
  select count(*) into n from public.feed_issue_lines where issue_id = p_id;
  if n = 0 then raise exception 'Agrega al menos una línea'; end if;
  select line_no, item_name into r from public.feed_issue_lines
   where issue_id = p_id and (qty is null or unit_cost is null or (cycle_id is not null and kind = 'alimento' and coalesce(kg, 0) <= 0))
   order by line_no limit 1;
  if found then raise exception 'Línea % (%): falta cantidad, kg o costo', r.line_no, r.item_name; end if;

  select l2.line_no, l2.item_name into r from public.feed_issue_lines l2
   where l2.issue_id = p_id and l2.cycle_id is null
     and not coalesce((select a.prorratea from public.product_account_for(hdr.company_id, l2.item_code, 'descargo', hdr.connection_id) a), false)
   order by l2.line_no limit 1;
  if found then raise exception 'Línea % (%): falta la piscina (solo los productos que se prorratean van sin centro de costo)', r.line_no, r.item_name; end if;

  select l2.line_no, p.name into r from public.feed_issue_lines l2 join public.cycles c on c.id = l2.cycle_id join public.ponds p on p.id = c.pond_id
   where l2.issue_id = p_id and c.closed_at is not null limit 1;
  if found then raise exception 'Línea %: la corrida de % ya está cerrada', r.line_no, r.name; end if;

  if not public.cost_period_is_open(hdr.company_id, hdr.date, hdr.connection_id) then
    raise exception 'El mes % está cerrado en esta conexión: usa una fecha de un mes abierto', to_char(hdr.date, 'MM/YYYY');
  end if;

  select confirm_limit_usd into lim from public.erp_connection_settings
   where company_id = hdr.company_id and connection_id = hdr.connection_id;
  if lim is not null and hdr.total > lim and not public.is_admin(hdr.company_id) then
    raise exception 'El descargo suma USD % y supera el tope de USD % para campo: queda en borrador para que lo confirme la administración',
      to_char(hdr.total, 'FM999G999G990D00'), to_char(lim, 'FM999G999G990D00');
  end if;

  perform pg_advisory_xact_lock(hashtext('feed_stock:' || hdr.warehouse_id::text));
  for r in
    select x.item_code, x.item_name, x.qty, x.unit,
           (p_stock->>x.item_code)::numeric as erp
      from (select item_code, min(item_name) item_name, min(unit) unit, sum(qty) qty
              from public.feed_issue_lines where issue_id = p_id group by item_code) x
  loop
    if r.erp is null then raise exception 'No se pudo leer el stock de % en el ERP', r.item_name; end if;
    if r.qty > r.erp + 0.0005 then
      raise exception 'Stock insuficiente de %: pides %, disponible % en el ERP', r.item_name, public.fmt_qty(r.qty), public.fmt_qty(greatest(r.erp, 0));
    end if;
  end loop;

  for l in select * from public.feed_issue_lines where issue_id = p_id order by line_no loop
    if l.cycle_id is null then
      null;
    elsif l.kind = 'insumo' then
      perform public.cost_sync_source(hdr.company_id, 'insumo', l.id, public.cost_stage(l.cycle_id, coalesce(l.phase_code, '30')),
        'INSUM', hdr.date, l.qty, coalesce(l.unit_name, l.unit), l.subtotal, label, l.item_name, hdr.connection_id);
    else
      insert into public.feedings(company_id, connection_id, doc_prefix, cycle_id, phase_code, date, kg, bags, brand, cost, warehouse_doc, notes, issue_line_id)
      values (hdr.company_id, hdr.connection_id, hdr.doc_prefix, l.cycle_id, l.phase_code, hdr.date, l.kg,
              case when coalesce(l.unit_name, 'SACO') ilike 'SAC%' then l.qty end, l.item_name, l.subtotal,
              label, nullif(concat_ws(' · ', hdr.reference, hdr.notes), ''), l.id)
      returning id into fid;
      update public.feed_issue_lines set feeding_id = fid where id = l.id;
    end if;
    insert into public.stock_movements(company_id, connection_id, warehouse_id, item_code, date, kind, qty, unit_cost, issue_id, line_id)
    values (hdr.company_id, hdr.connection_id, hdr.warehouse_id, l.item_code, hdr.date, 'salida', -l.qty, l.unit_cost, p_id, l.id);
    if l.kind = 'alimento' and l.cycle_id is not null then
      insert into public.feed_items(company_id, connection_id, erp_code, unit, kg_per_unit, unit_cost)
      values (hdr.company_id, hdr.connection_id, l.item_code, l.unit, l.kg_per_unit, l.unit_cost)
      on conflict (company_id, connection_id, erp_code) do update set unit_cost = excluded.unit_cost, updated_at = now();
    end if;
  end loop;

  update public.feed_issues set status = 'confirmado', confirmed_at = now(), confirmed_by = auth.uid() where id = p_id;
  perform public.feed_issue_log(p_id, 'confirmar', jsonb_build_object('status', 'borrador'),
    jsonb_build_object('status', 'confirmado', 'stock_erp', p_stock));
  return jsonb_build_object('id', p_id, 'doc_number', hdr.doc_number, 'doc_prefix', hdr.doc_prefix, 'connection_id', hdr.connection_id, 'lines', n);
end $$;

create or replace function public.void_feed_issue(p_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare hdr public.feed_issues; label text;
begin
  select * into hdr from public.feed_issues where id = p_id for update;
  if not found or not public.is_member(hdr.company_id) or not public.user_has_connection(hdr.company_id, hdr.connection_id, auth.uid()) then
    raise exception 'No se encontró el descargo';
  end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Escribe el motivo de la anulación'; end if;
  label := public.feed_issue_label(hdr.doc_number, hdr.doc_prefix);
  if hdr.status = 'borrador' then
    if hdr.created_by is distinct from auth.uid() and not public.is_admin(hdr.company_id) then
      raise exception 'Solo quien lo creó o la administración puede anular este borrador' using errcode = '42501';
    end if;
  elsif exists (select 1 from public.erp_inventory_sync where issue_id = p_id and status in ('enviado', 'existia') and erp_voided_at is null) then
    raise exception 'El descargo % está en el ERP: se anula primero allá (lo hace la app al anular)', label;
  elsif hdr.status = 'confirmado'
     or (hdr.status = 'contabilizado' and exists (select 1 from public.erp_inventory_sync where issue_id = p_id and erp_voided_at is not null)) then
    if not public.is_admin(hdr.company_id) then
      raise exception 'Solo la administración puede anular un descargo grabado' using errcode = '42501';
    end if;
    perform set_config('acui.descargo', '1', true);
    update public.feedings set voided_at = now(), void_reason = 'Descargo ' || label || ' anulado: ' || trim(p_reason)
     where issue_line_id in (select id from public.feed_issue_lines where issue_id = p_id) and voided_at is null;
    perform set_config('acui.descargo', '', true);
    insert into public.stock_movements(company_id, connection_id, warehouse_id, item_code, date, kind, qty, unit_cost, issue_id, line_id)
    select hdr.company_id, hdr.connection_id, hdr.warehouse_id, item_code, current_date, 'reverso', qty, unit_cost, p_id, id
      from public.feed_issue_lines where issue_id = p_id;
  else
    raise exception 'El descargo % está % y ya no se puede anular aquí', label, hdr.status;
  end if;
  update public.feed_issues set status = 'anulado', voided_at = now(), voided_by = auth.uid(), void_reason = trim(p_reason) where id = p_id;
  perform public.feed_issue_log(p_id, 'anular', jsonb_build_object('status', hdr.status), jsonb_build_object('status', 'anulado', 'void_reason', trim(p_reason)));
end $$;

-- Triggers de sincronización de inventario ERP (descargo, siembra, cosecha) propagando connection_id.
create or replace function public.erp_inv_on_issue()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.status = 'confirmado' and old.status is distinct from 'confirmado' then
    insert into public.erp_inventory_sync as s (company_id, connection_id, source, issue_id, created_cedula, reference)
    values (new.company_id, new.connection_id, 'descargo', new.id,
            public.erp_inv_cedula(new.company_id, coalesce(new.confirmed_by, auth.uid())),
            'ACUIMACHALA ' || public.feed_issue_label(new.doc_number, new.doc_prefix))
    on conflict (issue_id) do update
       set status = case when s.status = 'anulado' then 'pendiente' else s.status end,
           created_cedula = coalesce(s.created_cedula, excluded.created_cedula);
  elsif new.status = 'anulado' and old.status is distinct from 'anulado' then
    update public.erp_inventory_sync
       set status = 'anulado',
           message = case when erp_voided_at is not null then 'Anulado en la app y en el ERP' else 'Se anuló en la app antes de enviarse' end
     where issue_id = new.id and (status in ('pendiente', 'error') or erp_voided_at is not null);
  end if;
  return new;
end $$;

create or replace function public.erp_inv_on_cycle()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare sent boolean; conn_id uuid;
begin
  select true into sent from public.erp_inventory_sync
   where cycle_id = coalesce(new.id, old.id) and status in ('enviado', 'existia');
  if tg_op = 'DELETE' then
    if sent then raise exception 'La siembra de esta corrida ya está en el ERP: no se puede anular en la app'; end if;
    update public.erp_inventory_sync set status = 'anulado', message = 'Se anuló la corrida antes de enviarse'
     where cycle_id = old.id and status in ('pendiente', 'error');
    return old;
  end if;
  if sent and tg_op = 'UPDATE' and (new.larvae_item_code, new.larvae_qty, new.larvae_warehouse_id, new.stocking_date, new.pond_id)
       is distinct from (old.larvae_item_code, old.larvae_qty, old.larvae_warehouse_id, old.stocking_date, old.pond_id) then
    raise exception 'La siembra de esta corrida ya está en el ERP: la larva, la cantidad, la bodega y la fecha no se cambian en la app';
  end if;
  if new.larvae_item_code is not null and new.larvae_qty is not null and new.stocking_date is not null and not coalesce(sent, false) then
    conn_id := coalesce(
      new.larvae_connection_id,
      (select w.connection_id from public.warehouses w where w.id = new.larvae_warehouse_id),
      public.default_connection_id(new.company_id)
    );
    insert into public.erp_inventory_sync as s (company_id, connection_id, source, cycle_id, created_cedula, reference)
    values (new.company_id, conn_id, 'siembra', new.id, public.erp_inv_cedula(new.company_id, auth.uid()),
            'ACUIMACHALA SIEMBRA ' || coalesce((select c.path from public.cost_centers c where c.cycle_id = new.id order by c.depth limit 1), new.id::text))
    on conflict (cycle_id) do update
       set status = case when s.status = 'anulado' then 'pendiente' else s.status end,
           created_cedula = coalesce(s.created_cedula, excluded.created_cedula);
  end if;
  return new;
end $$;

create or replace function public.erp_inv_on_harvest()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare h public.harvests;
begin
  select * into h from public.harvests where id = new.id;
  if not found or h.legacy then return null; end if;
  if h.voided_at is not null then
    update public.erp_inventory_sync
       set status = 'anulado',
           message = case when erp_voided_at is not null then 'Anulada en la app y en el ERP' else 'Se anuló en la app antes de enviarse' end
     where harvest_id = h.id and (status in ('pendiente', 'error') or erp_voided_at is not null);
    return null;
  end if;
  if h.cost is null or coalesce(h.pounds, 0) <= 0 then return null; end if;
  insert into public.erp_inventory_sync as s (company_id, connection_id, source, harvest_id, created_cedula, reference)
  values (h.company_id, h.connection_id, 'cosecha', h.id, public.erp_inv_cedula(h.company_id, coalesce(h.created_by, auth.uid())),
          'ACUIMACHALA ' || public.harvest_label(h.doc_number, h.doc_prefix))
  on conflict (harvest_id) do update
     set status = case when s.status = 'anulado' and s.erp_voided_at is null then 'pendiente' else s.status end,
         created_cedula = coalesce(s.created_cedula, excluded.created_cedula);
  return null;
end $$;

create or replace function public.erp_inv_harvest_enqueue(p_harvest uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare h public.harvests; sid uuid;
begin
  select * into h from public.harvests where id = p_harvest;
  if not found or not public.is_member(h.company_id) or not public.user_has_connection(h.company_id, h.connection_id, auth.uid()) then
    raise exception 'No se encontró la cosecha';
  end if;
  if not public.is_admin(h.company_id) then
    raise exception 'Solo la administración puede enviar una cosecha al ERP' using errcode = '42501';
  end if;
  if h.legacy then raise exception 'Es una cosecha histórica (anterior a la valoración de 0048): no va al ERP' using errcode = 'P0001'; end if;
  if h.voided_at is not null then raise exception 'La cosecha está anulada: no va al ERP' using errcode = 'P0001'; end if;
  if h.cost is null then
    perform public.corrida_revalorar(h.cycle_id);
    select * into h from public.harvests where id = p_harvest;
  end if;
  if h.cost is null or coalesce(h.pounds, 0) <= 0 then
    raise exception 'La cosecha no tiene costo o libras: revisa su valoración en la corrida' using errcode = 'P0001';
  end if;
  insert into public.erp_inventory_sync as s (company_id, connection_id, source, harvest_id, created_cedula, reference)
  values (h.company_id, h.connection_id, 'cosecha', h.id, public.erp_inv_cedula(h.company_id, coalesce(h.created_by, auth.uid())),
          'ACUIMACHALA ' || public.harvest_label(h.doc_number, h.doc_prefix))
  on conflict (harvest_id) do update
     set status = case when s.status = 'anulado' and s.erp_voided_at is null then 'pendiente' else s.status end,
         created_cedula = coalesce(s.created_cedula, excluded.created_cedula)
  returning id into sid;
  return sid;
end $$;

create or replace function public.erp_inv_payload(p_sync uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  s public.erp_inventory_sync;
  h public.feed_issues;
  c record;
  w public.warehouses;
  k record;
  st public.erp_connection_settings;
  a record;
  prod text;
begin
  select * into s from public.erp_inventory_sync where id = p_sync;
  if not found or not public.is_member(s.company_id) or not public.user_has_connection(s.company_id, s.connection_id, auth.uid()) then
    return null;
  end if;

  if s.source = 'cosecha' then
    select hv.*, p.name as pond_name, f.name as farm_name into k
      from public.harvests hv join public.cycles cy on cy.id = hv.cycle_id
      left join public.ponds p on p.id = cy.pond_id left join public.farms f on f.id = p.farm_id
     where hv.id = s.harvest_id;
    if not found then return null; end if;
    select * into st from public.erp_connection_settings where company_id = s.company_id and connection_id = s.connection_id;
    select * into a from public.harvest_accounts(s.company_id, s.connection_id);
    prod := case when k.presentation = 'cola' then nullif(trim(st.harvest_item_code_cola), '') else nullif(trim(st.harvest_item_code), '') end;
    return jsonb_build_object(
      'sync_id', s.id, 'connection_id', s.connection_id, 'connection_code', public.connection_code(s.connection_id),
      'source', s.source, 'harvest_id', k.id, 'cycle_id', k.cycle_id,
      'tipo', 'ingreso',
      'transaccion', coalesce(st.erp_ing_tran, '005'),
      'documento',   public.harvest_label(k.doc_number, k.doc_prefix),
      'referencia',  s.reference,
      'fecha',       to_char(k.date, 'YYYY-MM-DD'),
      'bodega',      coalesce(st.harvest_warehouse_code, '4'),
      'bodega_nombre', 'Productos terminados',
      'cedula',      s.created_cedula,
      'observacion', left('Cosecha ' || coalesce(k.harvest_type, 'final') || ' ' || public.harvest_label(k.doc_number, k.doc_prefix) || ' · '
                          || coalesce(k.farm_name || ' · ', '') || coalesce(k.pond_name, '')
                          || ' · ' || to_char(k.pounds, 'FM999G999G990D00') || ' lb ' || coalesce(k.presentation, 'entero')
                          || case when k.emergency then ' · emergencia' else '' end, 255),
      'lineas', jsonb_build_array(jsonb_build_object(
        'producto', prod,
        'nombre',   case when k.presentation = 'cola' then 'Camarón cola' else 'Camarón entero' end,
        'cantidad', k.pounds,
        'total',    k.cost,
        'costo_app', case when k.pounds > 0 then round(k.cost / k.pounds, 6) end,
        'centro',   public.stage_center_code(k.cycle_id, '40'),
        'cuenta',   case when k.presentation = 'cola' then a.cola else a.entero end)));
  end if;

  if s.source = 'descargo' then
    select * into h from public.feed_issues where id = s.issue_id;
    select * into w from public.warehouses where id = h.warehouse_id;
    return jsonb_build_object(
      'sync_id', s.id, 'connection_id', s.connection_id, 'connection_code', public.connection_code(s.connection_id),
      'source', s.source, 'issue_id', h.id,
      'documento',   public.feed_issue_label(h.doc_number, h.doc_prefix),
      'referencia',  s.reference,
      'fecha',       to_char(h.date, 'YYYY-MM-DD'),
      'bodega',      trim(w.erp_code),
      'bodega_nombre', w.name,
      'cedula',      s.created_cedula,
      'observacion', left(coalesce(nullif(trim(h.notes), ''), nullif(trim(h.reference), ''), 'Descargo ' || public.feed_issue_label(h.doc_number, h.doc_prefix)), 255),
      'lineas', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'producto', l.item_code,
                 'nombre',   l.item_name,
                 'cantidad', l.qty,
                 'costo_app', l.unit_cost,
                 'centro',   case when l.cycle_id is not null then public.stage_center_code(l.cycle_id, l.phase_code) end,
                 'cuenta',   (public.product_account_for(h.company_id, l.item_code, 'descargo', s.connection_id)).credit_account)
               order by l.line_no)
          from public.feed_issue_lines l where l.issue_id = h.id), '[]'::jsonb));
  end if;

  select cy.*, p.name as pond_name, f.name as farm_name into c
    from public.cycles cy left join public.ponds p on p.id = cy.pond_id left join public.farms f on f.id = p.farm_id
   where cy.id = s.cycle_id;
  if not found then return null; end if;
  select * into w from public.warehouses where id = c.larvae_warehouse_id;
  return jsonb_build_object(
    'sync_id', s.id, 'connection_id', s.connection_id, 'connection_code', public.connection_code(s.connection_id),
    'source', s.source, 'cycle_id', c.id,
    'documento',   'Siembra ' || coalesce(c.farm_name || ' · ', '') || coalesce(c.pond_name, ''),
    'referencia',  s.reference,
    'fecha',       to_char(c.stocking_date, 'YYYY-MM-DD'),
    'bodega',      trim(w.erp_code),
    'bodega_nombre', w.name,
    'cedula',      s.created_cedula,
    'observacion', left('Siembra ' || coalesce(c.farm_name || ' · ', '') || coalesce(c.pond_name, '') || coalesce(' · ' || nullif(trim(c.hatchery), ''), ''), 255),
    'lineas', jsonb_build_array(jsonb_build_object(
      'producto', c.larvae_item_code, 'nombre', c.larvae_item_name, 'cantidad', c.larvae_qty, 'costo_app', c.larvae_unit_cost,
      'centro', public.stage_center_code(c.id, '20'),
      'cuenta', (public.product_account_for(c.company_id, c.larvae_item_code, 'siembra', s.connection_id)).credit_account)));
end $$;

drop function if exists public.erp_inv_pending(uuid, uuid);
create or replace function public.erp_inv_pending(p_company uuid, p_sync uuid default null, p_connection uuid default null)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(public.erp_inv_payload(s.id) order by s.created_at), '[]'::jsonb)
    from public.erp_inventory_sync s
   where s.company_id = p_company
     and s.connection_id = coalesce(p_connection, public.default_connection_id(p_company))
     and public.is_member(p_company)
     and public.user_has_connection(p_company, s.connection_id, auth.uid())
     and s.status in ('pendiente', 'error')
     and (p_sync is null or s.id = p_sync)
$$;

drop function if exists public.erp_inv_result(uuid, uuid, jsonb);
create or replace function public.erp_inv_result(p_company uuid, p_sync uuid, p_result jsonb, p_connection uuid default null)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  st text := p_result->>'estado';
  doc text;
  s public.erp_inventory_sync;
  hdr public.feed_issues;
  conn_id uuid := coalesce(p_connection, public.default_connection_id(p_company));
begin
  if not public.is_member(p_company) or not public.user_has_connection(p_company, conn_id, auth.uid()) then
    raise exception 'Sin acceso a esta conexión de la empresa' using errcode = '42501';
  end if;
  if st is null or st not in ('enviado', 'existia', 'error') then raise exception 'Estado no válido: %', st; end if;

  select * into s from public.erp_inventory_sync where company_id = p_company and id = p_sync for update;
  if not found then return; end if;
  if s.connection_id is distinct from conn_id then
    perform public.log_erp_firewall_violation(p_company, 'inventario_erp', 'erp_inv_result', 'erp_inventory_sync', s.id, s.connection_id, conn_id, conn_id, 'Intento de registrar resultado ERP desde otra conexión');
    raise exception 'Firewall ERP: cruce de conexión bloqueado en inventario ERP' using errcode = '23514';
  end if;

  update public.erp_inventory_sync x
     set status = st,
         message = left(p_result->>'mensaje', 500),
         attempts = x.attempts + 1,
         last_try_at = now(),
         erp_tran = coalesce(p_result->>'transaccion', x.erp_tran),
         erp_num_comp = coalesce((p_result->>'num_comp')::int, x.erp_num_comp),
         erp_num_sec = coalesce(p_result->>'num_sec', x.erp_num_sec),
         erp_total = case when st = 'enviado' then (p_result->>'total')::numeric else x.erp_total end,
         erp_lines = case when st = 'enviado' then p_result->'lineas' else x.erp_lines end,
         sent_at = case when st in ('enviado', 'existia') then now() else x.sent_at end,
         sent_by = case when st in ('enviado', 'existia') then auth.uid() else x.sent_by end
   where x.company_id = p_company and x.id = p_sync and x.connection_id = conn_id and x.status in ('pendiente', 'error')
  returning * into s;
  if not found or st = 'error' or s.issue_id is null then return; end if;

  select * into hdr from public.feed_issues where id = s.issue_id and company_id = p_company for update;
  if hdr.status <> 'confirmado' then return; end if;
  doc := coalesce(s.erp_tran, 'C001') || ' ' || coalesce(s.erp_num_sec, '') || coalesce(' · comp. ' || s.erp_num_comp, '');
  update public.feed_issues set erp_doc = doc where id = s.issue_id;
end $$;

drop function if exists public.erp_inv_failed(uuid, uuid, text);
create or replace function public.erp_inv_failed(p_company uuid, p_sync uuid, p_message text, p_connection uuid default null)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare conn_id uuid := coalesce(p_connection, public.default_connection_id(p_company));
begin
  if not public.is_member(p_company) or not public.user_has_connection(p_company, conn_id, auth.uid()) then
    raise exception 'Sin acceso a esta conexión' using errcode = '42501';
  end if;
  update public.erp_inventory_sync
     set status = 'error', message = left(p_message, 500), attempts = attempts + 1, last_try_at = now()
   where company_id = p_company and connection_id = conn_id and id = p_sync and status in ('pendiente', 'error');
end $$;

drop function if exists public.erp_inv_voided(uuid, uuid, jsonb);
create or replace function public.erp_inv_voided(p_company uuid, p_sync uuid, p_result jsonb, p_connection uuid default null)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare conn_id uuid := coalesce(p_connection, public.default_connection_id(p_company));
begin
  if not public.is_admin(p_company) or not public.user_has_connection(p_company, conn_id, auth.uid()) then
    raise exception 'Solo la administración' using errcode = '42501';
  end if;
  update public.erp_inventory_sync
     set message = left(p_result->>'mensaje', 500), last_try_at = now(),
         erp_voided_at = case when p_result->>'estado' in ('anulado', 'ya_anulado') then now() else erp_voided_at end,
         erp_voided_by = case when p_result->>'estado' in ('anulado', 'ya_anulado') then auth.uid() else erp_voided_by end
   where company_id = p_company and connection_id = conn_id and id = p_sync;
end $$;

drop function if exists public.erp_inv_cost_targets(uuid);
create or replace function public.erp_inv_cost_targets(p_company uuid, p_connection uuid default null)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'sync_id', s.id, 'connection_id', s.connection_id,
    'transaccion', coalesce(s.erp_tran, 'C001'),
    'num_comp', s.erp_num_comp, 'referencia', s.reference
  ) order by s.created_at desc), '[]'::jsonb)
    from (
      select * from public.erp_inventory_sync x
       where x.company_id = p_company
         and x.connection_id = coalesce(p_connection, public.default_connection_id(p_company))
         and public.is_admin(p_company)
         and public.user_has_connection(p_company, x.connection_id, auth.uid())
         and x.source <> 'cosecha'
         and x.status in ('enviado', 'existia') and x.erp_voided_at is null
         and x.erp_num_comp is not null and x.reference is not null and x.cost_final_at is null
       order by x.created_at desc limit 500
    ) s
$$;

drop function if exists public.erp_inv_cost_apply(uuid, jsonb);
create or replace function public.erp_inv_cost_apply(p_company uuid, p_egresos jsonb, p_connection uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  conn_id uuid := coalesce(p_connection, public.default_connection_id(p_company));
  e jsonb; s public.erp_inventory_sync; h public.feed_issues; c public.cycles;
  erp jsonb; app record; n int; i int; nu numeric; blk text; label text; mism text;
  revisados int := 0; cambiados int := 0; nlineas int := 0; alertas int := 0; avisos text[] := '{}';
  chg jsonb; prs uuid[]; pid uuid;
begin
  if not public.is_admin(p_company) or not public.user_has_connection(p_company, conn_id, auth.uid()) then
    raise exception 'Solo la administración relee el costo del ERP' using errcode = '42501';
  end if;
  for e in select * from jsonb_array_elements(coalesce(p_egresos, '[]'::jsonb)) loop
    select * into s from public.erp_inventory_sync
     where company_id = p_company and connection_id = conn_id
       and erp_num_comp = (e->>'num_comp')::int and reference = e->>'referencia'
       and status in ('enviado', 'existia') and erp_voided_at is null
     for update;
    if not found then continue; end if;
    revisados := revisados + 1;
    if coalesce((e->>'encontrado')::boolean, false) and trim(coalesce(e->>'estado', '')) not in ('', '0', '1') then
      update public.erp_inventory_sync set cost_final_at = now() where id = s.id;
    end if;
    if not coalesce((e->>'encontrado')::boolean, false) then
      update public.erp_inventory_sync set cost_checked_at = now(), cost_alert = 'No se encontró el comprobante ' || s.erp_num_comp || ' en el ERP' where id = s.id;
      alertas := alertas + 1; avisos := avisos || (s.reference || ': no se encontró en el ERP');
      continue;
    end if;
    if trim(coalesce(e->>'estado', '')) = '0' then
      update public.erp_inventory_sync set cost_checked_at = now(), cost_alert = 'Anulado en el ERP: anúlalo también en la app' where id = s.id;
      alertas := alertas + 1; avisos := avisos || (s.reference || ': está anulado en el ERP');
      continue;
    end if;

    select coalesce(jsonb_agg(x order by (x->>'linea')::int), '[]'::jsonb) into erp from jsonb_array_elements(coalesce(e->'lineas', '[]'::jsonb)) x;
    chg := '[]'::jsonb; mism := null;

    if s.source = 'descargo' then
      select * into h from public.feed_issues where id = s.issue_id for update;
      if not found then continue; end if;
      select count(*) into n from public.feed_issue_lines where issue_id = h.id;
      if n <> jsonb_array_length(erp) then
        mism := 'el ERP tiene ' || jsonb_array_length(erp) || ' líneas y la app ' || n;
      else
        i := 0;
        for app in select * from public.feed_issue_lines where issue_id = h.id order by line_no loop
          if trim(erp->i->>'producto') <> app.item_code then mism := 'la línea ' || (i + 1) || ' es de otro producto en el ERP'; exit; end if;
          nu := round((erp->i->>'costo')::numeric, 4);
          if nu is null or nu < 0 then mism := 'el ERP no tiene costo en la línea ' || (i + 1); exit; end if;
          if nu is distinct from app.unit_cost then
            chg := chg || jsonb_build_object('line_id', app.id, 'erp_line', (erp->i->>'linea')::int, 'item_code', app.item_code, 'item_name', app.item_name,
                                             'qty', app.qty, 'old', app.unit_cost, 'new', nu, 'old_amount', app.subtotal, 'new_amount', round(app.qty * nu, 2));
          end if;
          i := i + 1;
        end loop;
      end if;
      blk := case when mism is null and jsonb_array_length(chg) > 0 then public.erp_cost_issue_block(h) end;
    else
      select * into c from public.cycles where id = s.cycle_id for update;
      if not found then continue; end if;
      if jsonb_array_length(erp) <> 1 or trim(erp->0->>'producto') <> c.larvae_item_code then
        mism := 'la línea del ERP no es la larva de la siembra';
      else
        nu := round((erp->0->>'costo')::numeric, 6);
        if nu is null or nu < 0 then mism := 'el ERP no tiene costo';
        elsif round(nu, 4) is distinct from round(c.larvae_unit_cost, 4) then
          chg := jsonb_build_array(jsonb_build_object('erp_line', (erp->0->>'linea')::int, 'item_code', c.larvae_item_code, 'item_name', c.larvae_item_name,
                                   'qty', c.larvae_qty, 'old', c.larvae_unit_cost, 'new', nu, 'old_amount', c.larvae_cost, 'new_amount', round(c.larvae_qty * nu, 2)));
        end if;
      end if;
      blk := case when mism is null and jsonb_array_length(chg) > 0 then public.erp_cost_cycle_block(c) end;
    end if;

    if mism is not null then
      update public.erp_inventory_sync set cost_checked_at = now(), cost_alert = 'No se pudo comparar: ' || mism where id = s.id;
      alertas := alertas + 1; avisos := avisos || (s.reference || ': ' || mism);
      continue;
    end if;
    if jsonb_array_length(chg) = 0 then
      update public.erp_inventory_sync set cost_checked_at = now(), cost_alert = null where id = s.id;
      continue;
    end if;

    if blk is not null then
      insert into public.erp_cost_changes(company_id, connection_id, sync_id, source, issue_id, issue_line_id, cycle_id, erp_line, item_code, item_name, qty,
                                          old_unit_cost, new_unit_cost, old_amount, new_amount, status, reason)
      select p_company, conn_id, s.id, s.source, s.issue_id, (x->>'line_id')::uuid, s.cycle_id, (x->>'erp_line')::int, x->>'item_code', x->>'item_name', (x->>'qty')::numeric,
             (x->>'old')::numeric, (x->>'new')::numeric, (x->>'old_amount')::numeric, (x->>'new_amount')::numeric, 'alerta', 'No se recalculó: ' || blk
        from jsonb_array_elements(chg) x
      on conflict (sync_id, coalesce(erp_line, 0), new_unit_cost) where status = 'alerta' do nothing;
      update public.erp_inventory_sync set cost_checked_at = now(), cost_alert = 'El ERP cambió el costo y no se recalculó: ' || blk where id = s.id;
      alertas := alertas + 1; avisos := avisos || (s.reference || ': cambió el costo y no se recalculó (' || blk || ')');
      continue;
    end if;

    if s.source = 'descargo' then
      label := public.feed_issue_label(h.doc_number, h.doc_prefix);
      for i in 0..jsonb_array_length(chg) - 1 loop
        update public.feed_issue_lines set unit_cost = (chg->i->>'new')::numeric where id = (chg->i->>'line_id')::uuid returning * into app;
        if app.cycle_id is not null and app.kind = 'insumo' then
          perform public.cost_sync_source(h.company_id, 'insumo', app.id, public.cost_stage(app.cycle_id, coalesce(app.phase_code, '30')),
            'INSUM', h.date, app.qty, coalesce(app.unit_name, app.unit), app.subtotal, label, app.item_name, h.connection_id);
        elsif app.cycle_id is not null then
          perform set_config('acui.descargo', '1', true);
          update public.feedings set cost = app.subtotal where issue_line_id = app.id and voided_at is null;
          perform set_config('acui.descargo', '', true);
        end if;
        update public.stock_movements set unit_cost = app.unit_cost where line_id = app.id and kind = 'salida';
      end loop;
      update public.feed_issues set total = coalesce((select sum(subtotal) from public.feed_issue_lines where issue_id = h.id), 0) where id = h.id;
      select array_agg(distinct f.prorrateo_id) into prs from public.prorrateo_fuentes f
       where f.active and f.issue_line_id in (select (x->>'line_id')::uuid from jsonb_array_elements(chg) x);
      foreach pid in array coalesce(prs, '{}') loop perform public.erp_cost_reprorate(pid); end loop;
      perform public.accounting_build_descargo(h.id);
      perform public.feed_issue_log(h.id, 'costo_erp', jsonb_build_object('total', h.total),
        jsonb_build_object('total', (select total from public.feed_issues where id = h.id), 'lineas', chg));
    else
      update public.cycles set larvae_unit_cost = (chg->0->>'new')::numeric, larvae_cost = (chg->0->>'new_amount')::numeric where id = c.id;
    end if;

    insert into public.erp_cost_changes(company_id, connection_id, sync_id, source, issue_id, issue_line_id, cycle_id, erp_line, item_code, item_name, qty,
                                        old_unit_cost, new_unit_cost, old_amount, new_amount, status)
    select p_company, conn_id, s.id, s.source, s.issue_id, (x->>'line_id')::uuid, s.cycle_id, (x->>'erp_line')::int, x->>'item_code', x->>'item_name', (x->>'qty')::numeric,
           (x->>'old')::numeric, (x->>'new')::numeric, (x->>'old_amount')::numeric, (x->>'new_amount')::numeric, 'aplicado'
      from jsonb_array_elements(chg) x;
    update public.erp_inventory_sync
       set cost_checked_at = now(), cost_changed_at = now(), cost_alert = null,
           erp_total = case when s.source = 'descargo' then (select total from public.feed_issues where id = s.issue_id)
                            else (select larvae_cost from public.cycles where id = s.cycle_id) end
     where id = s.id;
    cambiados := cambiados + 1; nlineas := nlineas + jsonb_array_length(chg);
  end loop;

  update public.erp_connection_settings set erp_cost_checked_at = now()
   where company_id = p_company and connection_id = conn_id;
  if conn_id = public.default_connection_id(p_company) then
    update public.inventory_settings set erp_cost_checked_at = now() where company_id = p_company;
  end if;
  return jsonb_build_object('revisados', revisados, 'cambiados', cambiados, 'lineas', nlineas, 'alertas', alertas, 'avisos', to_jsonb(avisos));
end $$;

-- =====================================================================
-- 7. Costos, Saldos, Cosechas, Prorrateos, NIC 41 y Diarios por conexión
--    (p_connection IS NULL en funciones de consulta = Consolidado AZ + PL)
-- =====================================================================
drop function if exists public.corrida_saldos(uuid, date, uuid, uuid);
create or replace function public.corrida_saldos(cyid uuid, upto date, h_id uuid, aj_id uuid, p_connection uuid default null)
returns table(stage text, saldo numeric)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with k as (select c.id, c.company_id, c.path from public.cost_centers c where c.cycle_id = cyid),
  st as (select c.id, c.code from public.cost_centers c join k on c.parent_id = k.id where c.kind = 'etapa'),
  h0 as (select date, created_at, id from public.harvests where id = h_id),
  x as (
    select coalesce(st.code, '30') as stage, m.amount
      from public.cost_movements m
      join public.cost_centers c on c.id = m.cost_center_id
      join k on c.company_id = k.company_id
            and c.path ~>=~ k.path
            and c.path ~<~ (k.path || '/')
            and (c.path = k.path or c.path like k.path || '.%')
      left join st on st.id = c.id
     where (upto is null or m.date <= upto)
       and (p_connection is null or m.connection_id = p_connection)
    union all
    select l.stage, -l.amount
      from public.harvest_cost_lines l join public.harvests h on h.id = l.harvest_id
     where h.cycle_id = cyid and h.voided_at is null and not h.legacy and l.stage <> 'cif'
       and (p_connection is null or h.connection_id = p_connection)
       and h.id is distinct from h_id
       and (h_id is null or (h.date, h.created_at, h.id) < (select h0.date, h0.created_at, h0.id from h0))
    union all
    select l.stage, -l.amount
      from public.corrida_ajuste_lineas l join public.corrida_ajustes a on a.id = l.ajuste_id
     where a.cycle_id = cyid and a.status = 'activo' and a.id is distinct from aj_id
       and (p_connection is null or a.connection_id = p_connection)
       and (upto is null or a.date <= upto)
  )
  select x.stage, sum(x.amount) from x group by x.stage order by x.stage
$$;

drop function if exists public.farm_cif_saldos(uuid, uuid, date, uuid);
create or replace function public.farm_cif_saldos(cid uuid, fid uuid, upto date, skip_hid uuid, p_connection uuid default null)
returns table(center_id uuid, saldo numeric)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with h0 as (select date, created_at, id from public.harvests where id = skip_hid),
  cif_centers as (
    select c.id
      from public.cost_centers f
      join public.cost_centers c on c.company_id = f.company_id
       and c.path ~>=~ (f.path || '.90')
       and c.path ~<~ (f.path || '.91')
       and c.path like f.path || '.90%'
       and split_part(substr(c.path, length(f.path) + 2), '.', 1) between '901' and '905'
     where f.company_id = cid and f.farm_id = fid
  ),
  x as (
    select m.cost_center_id as center_id, m.amount
      from public.cost_movements m
      join cif_centers c on c.id = m.cost_center_id
     where m.company_id = cid
       and (p_connection is null or m.connection_id = p_connection)
       and (upto is null or m.date <= upto)
    union all
    select l.center_id, -l.amount
      from public.harvest_cost_lines l
      join public.harvests h on h.id = l.harvest_id
      join cif_centers c on c.id = l.center_id
     where h.company_id = cid and h.voided_at is null and not h.legacy and l.stage = 'cif'
       and (p_connection is null or h.connection_id = p_connection)
       and h.id is distinct from skip_hid
       and (skip_hid is null or (h.date, h.created_at, h.id) < (select h0.date, h0.created_at, h0.id from h0))
       and (upto is null or h.date <= upto)
  )
  select x.center_id, round(sum(x.amount), 2) as saldo
    from x
   group by x.center_id
  having round(sum(x.amount), 2) <> 0
   order by x.center_id
$$;

drop function if exists public.harvest_cif_pendiente(uuid, date);
create or replace function public.harvest_cif_pendiente(cyid uuid, d date, p_connection uuid default null)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare cid uuid; fid uuid; pend numeric; n int; conn_id uuid;
begin
  select y.company_id, p.farm_id into cid, fid from public.cycles y join public.ponds p on p.id = y.pond_id where y.id = cyid;
  if fid is null then return null; end if;
  conn_id := coalesce(p_connection, public.default_connection_id(cid));
  select coalesce(sum(v.amount), 0), count(*) into pend, n from public.prorrateo_pendientes v
   where v.company_id = cid and v.connection_id = conn_id and v.date <= d and (v.farm_id = fid or v.farm_id is null);
  if n > 0 then
    return format('Antes de cosechar prorratea los descargos sin centro de costo de esta camaronera en esta conexión (%s por USD %s) en Costos › Prorrateo',
                  n, to_char(pend, 'FM999G999G990D00'));
  end if;
  return null;
end $$;

create or replace function public.harvests_cif_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare msg text;
begin
  if new.legacy or new.voided_at is not null then return new; end if;
  if tg_op = 'UPDATE' and (new.cycle_id, new.date, new.connection_id) is not distinct from (old.cycle_id, old.date, old.connection_id) then return new; end if;
  msg := public.harvest_cif_pendiente(new.cycle_id, new.date, new.connection_id);
  if msg is not null then raise exception '%', msg using errcode = 'P0001'; end if;
  return new;
end $$;

create or replace function public.harvest_value(hid uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  h public.harvests;
  pop bigint; w numeric; bio numeric; pct numeric; r record; amt numeric; tot numeric := 0;
  fid uuid; my_ha numeric; tot_ha numeric; cif_share numeric;
begin
  select * into h from public.harvests where id = hid;
  if not found or h.legacy then return; end if;
  if exists (select 1 from public.accounting_entries where source = 'cosecha' and source_id = hid and exported_at is not null) then return; end if;
  if h.voided_at is null and public.harvest_in_erp(hid) then return; end if;
  delete from public.harvest_cost_lines where harvest_id = hid;
  if h.voided_at is not null then
    update public.harvests set cost = null, cost_pct = null, biomass_lb = null, valued_at = null where id = hid;
    return;
  end if;

  if h.harvest_type = 'raleo' then
    pop := coalesce(h.population_est, public.corrida_poblacion(h.cycle_id, h.date, hid));
    w := coalesce(h.avg_weight_g, (select s.avg_weight_g from public.samplings s
           where s.cycle_id = h.cycle_id and s.voided_at is null and s.avg_weight_g > 0 and s.date <= h.date
           order by s.date desc, s.created_at desc limit 1));
    if pop is null or pop <= 0 then
      raise exception 'Para valorar el raleo falta la población: registra un muestreo de población o escribe la población estimada' using errcode = 'P0001';
    end if;
    if w is null or w <= 0 then raise exception 'Para valorar el raleo falta el peso promedio (g)' using errcode = 'P0001'; end if;
    bio := round(pop * w / 453.59237, 2);
    pct := h.pounds / bio;
    if pct >= 1 then
      raise exception 'Las % lb del raleo igualan o pasan la biomasa estimada (% lb). Revisa la población o registra la cosecha final',
        to_char(h.pounds, 'FM999G999G990'), to_char(bio, 'FM999G999G990') using errcode = 'P0001';
    end if;
    for r in select * from public.corrida_saldos(h.cycle_id, h.date, hid, null, h.connection_id) loop
      amt := case when r.stage = '40' then round(r.saldo, 2) else round(r.saldo * pct, 2) end;
      continue when amt = 0;
      insert into public.harvest_cost_lines(company_id, connection_id, harvest_id, stage, center_id, amount)
        values (h.company_id, h.connection_id, hid, r.stage, public.cost_stage(h.cycle_id, r.stage), amt);
      tot := tot + amt;
    end loop;
  else
    pct := 1; bio := null;
    for r in select * from public.corrida_saldos(h.cycle_id, null, hid, null, h.connection_id) loop
      amt := round(r.saldo, 2);
      continue when amt = 0;
      insert into public.harvest_cost_lines(company_id, connection_id, harvest_id, stage, center_id, amount)
        values (h.company_id, h.connection_id, hid, r.stage, public.cost_stage(h.cycle_id, r.stage), amt);
      tot := tot + amt;
    end loop;
  end if;

  select p.farm_id, coalesce(p.hectares, 1) into fid, my_ha
    from public.cycles y join public.ponds p on p.id = y.pond_id
   where y.id = h.cycle_id;

  if fid is not null then
    select coalesce(sum(coalesce(po.hectares, 1)), 0) into tot_ha
      from public.cycles y join public.ponds po on po.id = y.pond_id
     where y.company_id = h.company_id
       and po.farm_id = fid
       and coalesce(po.kind, 'piscina') <> 'precriadero'
       and y.stocking_date is not null and y.stocking_date <= h.date
       and (
         y.id = h.cycle_id
         or (
           (y.closed_at is null or y.closed_at >= h.date)
           and not exists (
             select 1 from public.harvests hf
              where hf.cycle_id = y.id and hf.connection_id = h.connection_id
                and hf.voided_at is null and not hf.legacy and hf.harvest_type = 'final'
                and (hf.date, hf.created_at, hf.id) < (h.date, h.created_at, hid)
           )
         )
       );

    if tot_ha > 0 then
      cif_share := least(my_ha / tot_ha, 1);
      for r in select * from public.farm_cif_saldos(h.company_id, fid, h.date, hid, h.connection_id) loop
        amt := case when h.harvest_type = 'raleo' then round(r.saldo * cif_share * pct, 2)
                    when cif_share >= 0.999999 then round(r.saldo, 2)
                    else round(r.saldo * cif_share, 2) end;
        continue when amt = 0;
        insert into public.harvest_cost_lines(company_id, connection_id, harvest_id, stage, center_id, amount)
          values (h.company_id, h.connection_id, hid, 'cif', r.center_id, amt);
        tot := tot + amt;
      end loop;
    end if;
  end if;

  update public.harvests set cost = tot, cost_pct = round(pct, 6), biomass_lb = bio, valued_at = now() where id = hid;
end $$;

-- Prorrateos por conexión
create or replace function public.prorratear(cid uuid, p jsonb)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  conn_id uuid := coalesce(nullif(p->>'connection_id', '')::uuid, public.default_connection_id(cid));
  pfx text := coalesce(public.connection_code(conn_id), '');
  cy uuid; d date := coalesce(nullif(p->>'date', '')::date, current_date);
  cif boolean := p->>'destino' = 'cif';
  pid uuid; src record; ids uuid[]; ws numeric[]; amts numeric[]; i int; n int; el uuid; tot numeric := 0; st text := coalesce(nullif(p->>'stage', ''), '30');
begin
  if not public.is_admin(cid) or not public.user_has_connection(cid, conn_id, auth.uid()) then
    raise exception 'Solo la administración con acceso a esta conexión puede prorratear' using errcode = '42501';
  end if;
  if d > current_date + 1 then raise exception 'La fecha no puede ser futura'; end if;
  if not public.cost_period_is_open(cid, d, conn_id) then
    raise exception 'El mes % está cerrado en esta conexión: usa una fecha de un mes abierto', to_char(d, 'MM/YYYY') using errcode = 'P0001';
  end if;
  if cif then
    select array_agg(x.center_id order by x.path), array_agg(x.weight order by x.path) into ids, ws
      from public.prorrateo_cif_centros(cid, p) x where x.weight > 0;
  else
    select array_agg(x.cycle_id order by x.label), array_agg(x.weight order by x.label) into ids, ws
      from public.prorrateo_pesos(cid, p) x where x.weight > 0;
  end if;
  n := coalesce(array_length(ids, 1), 0);
  if n = 0 then
    if cif then raise exception 'Ninguno de los centros CIF elegidos tiene base mayor que cero: elige otros centros o cambia la base' using errcode = 'P0001'; end if;
    raise exception 'No hay corridas con base mayor que cero para repartir: cambia la base, la camaronera o las piscinas' using errcode = 'P0001';
  end if;
  if not exists (select 1 from jsonb_array_elements_text(coalesce(p->'line_ids', '[]'))) then raise exception 'Elige al menos un descargo por prorratear'; end if;
  el := (select id from public.cost_elements where company_id = cid and code = 'INSUM');
  if el is null then raise exception 'Falta el elemento de costo INSUM'; end if;

  insert into public.prorrateos(company_id, connection_id, doc_prefix, doc_number, date, farm_id, basis, stage, cycle_ids, center_ids, destino, note)
  values (cid, conn_id, pfx, public.next_doc_number(cid, 'prorrateos', conn_id), d, nullif(p->>'farm_id', '')::uuid,
          coalesce(nullif(p->>'basis', ''), case when cif then 'iguales' else 'hectareas' end), st,
          case when not cif and jsonb_typeof(p->'cycle_ids') = 'array' and jsonb_array_length(p->'cycle_ids') > 0 then array(select jsonb_array_elements_text(p->'cycle_ids')::uuid) end,
          case when cif then ids end,
          case when cif then 'cif' else 'corridas' end,
          nullif(trim(p->>'note'), ''))
  returning id into pid;

  for src in select v.* from public.prorrateo_pendientes v
              where v.company_id = cid and v.connection_id = conn_id
                and v.issue_line_id in (select jsonb_array_elements_text(p->'line_ids')::uuid)
              order by v.date, v.doc_number
  loop
    insert into public.prorrateo_fuentes(prorrateo_id, company_id, connection_id, issue_line_id, amount)
      values (pid, cid, conn_id, src.issue_line_id, src.amount);
    amts := public.split_by_weight(src.amount, ws);
    for i in 1..n loop
      insert into public.prorrateo_lineas(prorrateo_id, company_id, connection_id, issue_line_id, cycle_id, center_id, weight, amount)
      values (pid, cid, conn_id, src.issue_line_id, case when cif then null else ids[i] end, case when cif then ids[i] end, ws[i], amts[i]);
      if amts[i] <> 0 then
        insert into public.cost_movements(company_id, connection_id, cost_center_id, cost_element_id, date, amount, source_type, source_id, note)
        values (cid, conn_id, case when cif then ids[i] else public.cost_stage(ids[i], st) end, el, d, amts[i], 'prorrateo', pid, 'Prorrateo de ' || src.item_name);
      end if;
    end loop;
    tot := tot + src.amount;
  end loop;
  if tot = 0 and not exists (select 1 from public.prorrateo_fuentes where prorrateo_id = pid) then
    raise exception 'Los descargos elegidos no pertenecen a esta conexión o ya no están pendientes por prorratear';
  end if;
  update public.prorrateos set total = tot where id = pid;
  perform public.accounting_build_prorrateo(pid);
  if not coalesce(cif, false) then
    foreach cy in array ids loop
      if exists (select 1 from public.cycles where id = cy and closed_at is not null)
         or exists (select 1 from public.harvests where cycle_id = cy and connection_id = conn_id and harvest_type = 'final' and voided_at is null) then
        perform public.corrida_revalorar(cy);
      end if;
    end loop;
  end if;
  return pid;
end $$;

create or replace function public.anular_prorrateo(pid uuid, reason text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare t public.prorrateos; cy uuid;
begin
  select * into t from public.prorrateos where id = pid for update;
  if not found or not public.is_admin(t.company_id) or not public.user_has_connection(t.company_id, t.connection_id, auth.uid()) then
    raise exception 'No se encontró el prorrateo' using errcode = '42501';
  end if;
  if t.status = 'anulado' then return; end if;
  if coalesce(trim(reason), '') = '' then raise exception 'Escribe el motivo de la anulación'; end if;
  if not public.cost_period_is_open(t.company_id, t.date, t.connection_id) then
    raise exception 'El mes % está cerrado: no se puede anular', to_char(t.date, 'MM/YYYY') using errcode = 'P0001';
  end if;
  if exists (select 1 from public.accounting_entries where company_id = t.company_id and connection_id = t.connection_id and source = 'prorrateo' and source_id = pid and exported_at is not null) then
    raise exception 'El diario de este prorrateo ya se exportó al ERP: no se puede anular' using errcode = 'P0001';
  end if;
  delete from public.cost_movements where company_id = t.company_id and connection_id = t.connection_id and source_type = 'prorrateo' and source_id = pid;
  update public.prorrateo_fuentes set active = false where prorrateo_id = pid;
  update public.prorrateos set status = 'anulado', voided_at = now(), voided_by = auth.uid(), void_reason = trim(reason) where id = pid;
  perform public.accounting_build_prorrateo(pid);
  for cy in select distinct l.cycle_id from public.prorrateo_lineas l join public.cycles y on y.id = l.cycle_id
             where l.prorrateo_id = pid
               and (y.closed_at is not null or exists (select 1 from public.harvests h where h.cycle_id = y.id and h.connection_id = t.connection_id and h.harvest_type = 'final' and h.voided_at is null)) loop
    perform public.corrida_revalorar(cy);
  end loop;
end $$;

create or replace function public.prorrateo_vista(cid uuid, p jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  conn_id uuid := coalesce(nullif(p->>'connection_id', '')::uuid, public.default_connection_id(cid));
  total numeric; w numeric; out jsonb;
begin
  select coalesce(sum(amount), 0) into total from public.prorrateo_pendientes
   where company_id = cid and connection_id = conn_id
     and issue_line_id in (select jsonb_array_elements_text(coalesce(p->'line_ids', '[]'))::uuid);
  if p->>'destino' = 'cif' then
    select coalesce(sum(x.weight), 0) into w from public.prorrateo_cif_centros(cid, p) x;
    select coalesce(jsonb_agg(jsonb_build_object('id', x.center_id, 'label', x.label, 'path', x.path, 'weight', x.weight,
             'pct', case when w > 0 then round(x.weight * 100 / w, 2) else 0 end,
             'amount', case when w > 0 then round(total * x.weight / w, 2) else 0 end) order by x.path), '[]')
      into out from public.prorrateo_cif_centros(cid, p) x;
  else
    select coalesce(sum(x.weight), 0) into w from public.prorrateo_pesos(cid, p) x where x.weight > 0;
    select coalesce(jsonb_agg(jsonb_build_object('id', x.cycle_id, 'cycle_id', x.cycle_id, 'label', x.label, 'weight', x.weight,
             'pct', case when w > 0 then round(x.weight * 100 / w, 2) else 0 end,
             'amount', case when w > 0 then round(total * x.weight / w, 2) else 0 end) order by x.label), '[]')
      into out from public.prorrateo_pesos(cid, p) x where x.weight > 0;
  end if;
  return jsonb_build_object('total', total, 'destinos', out);
end $$;

-- Valor Razonable NIC 41 por conexión
drop function if exists public.vr_candidatos(uuid, date);
create or replace function public.vr_candidatos(cid uuid, d date, p_connection uuid default null)
returns table(cycle_id uuid, pond_label text, farm_name text, center_code text, stocking_date date, population bigint, avg_weight_g numeric, biomass_lb numeric, book_cost numeric, prev_adjustment numeric)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  conn_id uuid := coalesce(p_connection, public.default_connection_id(cid));
  prev_id uuid;
begin
  if not public.is_admin(cid) or not public.user_has_connection(cid, conn_id, auth.uid()) then
    raise exception 'Solo la administración puede consultar valor razonable' using errcode = '42501';
  end if;
  select v.id into prev_id from public.valuaciones_nic41 v
   where v.company_id = cid and v.connection_id = conn_id and v.status = 'aplicado' and v.date <= d
   order by v.date desc, v.doc_number desc limit 1;

  return query
  with base as (
    select
      y.id as cyid, p.name as pond_name, coalesce(f.name, 'Sin camaronera') as fname,
      public.stage_center_code(y.id, '30') as ccode, y.stocking_date as sdate,
      coalesce(
        public.corrida_poblacion(y.id, d, null),
        greatest(
          coalesce(y.larvae_stocked, 0) - coalesce((
            select sum(round(h.pounds * 453.59237 / h.avg_weight_g))::bigint
              from public.harvests h
             where h.cycle_id = y.id and h.voided_at is null and h.date <= d and h.avg_weight_g > 0
          ), 0), 0
        )
      )::bigint as pop,
      (select s.avg_weight_g from public.samplings s
        where s.cycle_id = y.id and s.voided_at is null and s.avg_weight_g > 0 and s.date <= d
        order by s.date desc, s.created_at desc limit 1) as wt,
      coalesce((select round(sum(cs.saldo), 2) from public.corrida_saldos(y.id, d, null, null, conn_id) cs), 0) as bcost
    from public.cycles y
    join public.ponds p on p.id = y.pond_id
    left join public.farms f on f.id = p.farm_id
   where y.company_id = cid and y.closed_at is null and y.stocking_date is not null and y.stocking_date <= d
     and coalesce(p.kind, 'piscina') <> 'precriadero'
  )
  select b.cyid, b.pond_name, b.fname, b.ccode, b.sdate, b.pop, b.wt,
         case when b.pop > 0 and b.wt is not null and b.wt > 0 then round((b.pop * b.wt) / 453.59237, 2) else 0::numeric end,
         b.bcost,
         coalesce((select l.adjustment from public.valuacion_nic41_lineas l where l.valuacion_id = prev_id and l.cycle_id = b.cyid limit 1), 0::numeric)
  from base b
  order by b.fname, b.pond_name;
end $$;

create or replace function public.crear_valor_razonable(cid uuid, p jsonb)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  conn_id uuid := coalesce(nullif(p->>'connection_id', '')::uuid, public.default_connection_id(cid));
  pfx text := coalesce(public.connection_code(conn_id), '');
  d date := coalesce(nullif(p->>'date', '')::date, current_date);
  prev_id uuid; vid uuid; a record; ln jsonb; cy record; cc text;
  bio numeric; mp numeric; hc numeric; vrn numeric; bcost numeric; adj numeric;
  t_vrn numeric := 0; t_book numeric := 0; t_gain numeric := 0; t_loss numeric := 0; t_net numeric := 0; cnt int := 0;
begin
  if not public.is_admin(cid) or not public.user_has_connection(cid, conn_id, auth.uid()) then
    raise exception 'Solo la administración puede registrar valor razonable' using errcode = '42501';
  end if;
  if d > current_date + 1 then raise exception 'La fecha no puede ser futura'; end if;
  if not public.cost_period_is_open(cid, d, conn_id) then
    raise exception 'El mes % está cerrado en esta conexión: usa una fecha de un mes abierto', to_char(d, 'MM/YYYY') using errcode = 'P0001';
  end if;

  select * into a from public.vr_accounts(cid, conn_id);
  select v.id into prev_id from public.valuaciones_nic41 v
   where v.company_id = cid and v.connection_id = conn_id and v.status = 'aplicado' and v.date <= d
   order by v.date desc, v.doc_number desc limit 1;

  insert into public.valuaciones_nic41(company_id, connection_id, doc_prefix, doc_number, date, reverses_id, tax_rate, note)
  values (cid, conn_id, pfx, public.next_doc_number(cid, 'valuaciones_nic41', conn_id), d, prev_id, a.tax_rate, nullif(trim(p->>'note'), ''))
  returning id into vid;

  for ln in select * from jsonb_array_elements(coalesce(p->'lines', '[]'::jsonb)) loop
    select y.id, y.company_id, y.closed_at, po.name as pond_name into cy
      from public.cycles y join public.ponds po on po.id = y.pond_id
     where y.id = (ln->>'cycle_id')::uuid and y.company_id = cid;
    if not found then continue; end if;
    bio := round(coalesce(nullif(ln->>'biomass_lb', '')::numeric, 0), 2);
    mp := coalesce(nullif(ln->>'market_price_lb', '')::numeric, 0);
    hc := coalesce(nullif(ln->>'harvest_cost_lb', '')::numeric, 0);
    bcost := coalesce((select round(sum(cs.saldo), 2) from public.corrida_saldos(cy.id, d, null, null, conn_id) cs), 0);
    vrn := round(greatest(bio * (mp - hc), 0), 2);
    adj := round(vrn - bcost, 2);
    cc := public.stage_center_code(cy.id, '30');

    insert into public.valuacion_nic41_lineas(
      valuacion_id, company_id, connection_id, cycle_id, pond_label, center_code,
      population, avg_weight_g, biomass_lb, market_price_lb, harvest_cost_lb,
      vrn, book_cost, adjustment, note
    ) values (
      vid, cid, conn_id, cy.id, cy.pond_name, cc,
      nullif(ln->>'population', '')::bigint, nullif(ln->>'avg_weight_g', '')::numeric,
      bio, mp, hc, vrn, bcost, adj, nullif(trim(ln->>'note'), '')
    );

    t_vrn := t_vrn + vrn; t_book := t_book + bcost;
    if adj > 0 then t_gain := t_gain + adj; elsif adj < 0 then t_loss := t_loss + abs(adj); end if;
    t_net := t_net + adj;
    if adj <> 0 then cnt := cnt + 1; end if;
  end loop;

  if cnt = 0 and prev_id is null then
    raise exception 'No hay ninguna piscina con ajuste distinto de cero para registrar';
  end if;

  update public.valuaciones_nic41 set
    total_vrn = round(t_vrn, 2), total_book = round(t_book, 2),
    total_gain = round(t_gain, 2), total_loss = round(t_loss, 2),
    net_adjustment = round(t_net, 2), deferred_tax = round(t_net * (a.tax_rate / 100.0), 2)
  where id = vid;

  perform public.accounting_build_valor_razonable(vid);
  return vid;
end $$;

create or replace function public.anular_valor_razonable(vid uuid, reason text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare v public.valuaciones_nic41;
begin
  select * into v from public.valuaciones_nic41 where id = vid for update;
  if not found or not public.is_admin(v.company_id) or not public.user_has_connection(v.company_id, v.connection_id, auth.uid()) then
    raise exception 'No se encontró la valuación' using errcode = '42501';
  end if;
  if v.status = 'anulado' then return; end if;
  if coalesce(trim(reason), '') = '' then raise exception 'Escribe el motivo de la anulación'; end if;
  if not public.cost_period_is_open(v.company_id, v.date, v.connection_id) then
    raise exception 'El mes % está cerrado: no se puede anular', to_char(v.date, 'MM/YYYY') using errcode = 'P0001';
  end if;
  if exists (select 1 from public.accounting_entries where company_id = v.company_id and connection_id = v.connection_id and source = 'valor_razonable' and source_id = vid and exported_at is not null) then
    raise exception 'El diario de esta valuación ya se exportó al ERP: no se puede anular' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.valuaciones_nic41 where reverses_id = vid and status = 'aplicado') then
    raise exception 'Existe una valuación posterior vigente que ya reversó esta valuación: anula primero la más reciente' using errcode = 'P0001';
  end if;
  update public.valuaciones_nic41 set status = 'anulado', voided_at = now(), voided_by = auth.uid(), void_reason = trim(reason) where id = vid;
  perform public.accounting_build_valor_razonable(vid);
end $$;

-- =====================================================================
-- 8. Contabilidad y Diarios ERP (propagando connection_id + Firewall)
-- =====================================================================
drop function if exists public.accounting_put_entry(uuid, text, uuid, date, text, text, jsonb, text);
create or replace function public.accounting_put_entry(
  cid uuid, src text, sid uuid, d date, p_doc text, p_desc text, lns jsonb, miss text, p_connection uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  conn_id uuid := coalesce(p_connection, public.default_connection_id(cid));
  eid uuid; ex timestamptz; td numeric; tc numeric;
begin
  select id, exported_at into eid, ex
    from public.accounting_entries
   where company_id = cid and connection_id = conn_id and source = src and source_id = sid;
  if ex is not null then return eid; end if;
  if eid is null then
    insert into public.accounting_entries(company_id, connection_id, source, source_id, date, doc, description)
      values (cid, conn_id, src, sid, d, p_doc, p_desc) returning id into eid;
  else
    update public.accounting_entries set date = d, doc = p_doc, description = p_desc, updated_at = now() where id = eid;
    delete from public.accounting_entry_lines where entry_id = eid;
  end if;
  insert into public.accounting_entry_lines(entry_id, company_id, connection_id, line_no, account_code, account_name, cost_center_code, debit, credit, description)
  select eid, cid, conn_id, row_number() over (order by (l.debit > 0) desc, l.account nulls last, l.center nulls last),
         l.account, l.name, l.center, round(l.debit, 2), round(l.credit, 2), l.description
    from jsonb_to_recordset(lns) as l(account text, name text, center text, debit numeric, credit numeric, description text)
   where round(coalesce(l.debit, 0), 2) <> 0 or round(coalesce(l.credit, 0), 2) <> 0;
  select coalesce(sum(debit), 0), coalesce(sum(credit), 0) into td, tc from public.accounting_entry_lines where entry_id = eid;
  update public.accounting_entries set total_debit = td, total_credit = tc,
    missing = coalesce(miss, case when td = 0 then 'Sin valor' end),
    status = case when miss is null and td > 0 and td = tc then 'listo' else 'incompleto' end,
    updated_at = now()
  where id = eid;
  return eid;
end $$;

drop function if exists public.accounting_write_entry(uuid, text, uuid, date, text, text, text, jsonb);
create or replace function public.accounting_write_entry(
  cid uuid, src text, sid uuid, d date, p_doc text, p_desc text, mov text, lns jsonb, p_connection uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  conn_id uuid := coalesce(p_connection, public.default_connection_id(cid));
  eid uuid; ex timestamptz; miss text; td numeric; tc numeric;
begin
  select id, exported_at into eid, ex
    from public.accounting_entries
   where company_id = cid and connection_id = conn_id and source = src and source_id = sid;
  if ex is not null then return eid; end if;
  if eid is null then
    insert into public.accounting_entries(company_id, connection_id, source, source_id, date, doc, description)
      values (cid, conn_id, src, sid, d, p_doc, p_desc) returning id into eid;
  else
    update public.accounting_entries set date = d, doc = p_doc, description = p_desc, updated_at = now() where id = eid;
    delete from public.accounting_entry_lines where entry_id = eid;
  end if;

  drop table if exists _ae;
  create temp table _ae on commit drop as
    select l.product_code, l.center, round(l.amount, 2) as amount, l.description,
           coalesce(nullif(trim(l.debit_account), ''), a.debit_account) as debit_account,
           case when nullif(trim(l.debit_account), '') is not null then l.debit_name else a.debit_name end as debit_name,
           a.credit_account, a.credit_name
      from jsonb_to_recordset(lns) as l(product_code text, center text, amount numeric, description text, debit_account text, debit_name text)
      left join lateral public.product_account_for(cid, l.product_code, mov, conn_id) a on true
     where round(coalesce(l.amount, 0), 2) <> 0;

  insert into public.accounting_entry_lines(entry_id, company_id, connection_id, line_no, account_code, account_name, cost_center_code, debit, credit, description)
  select eid, cid, conn_id, row_number() over (order by side, account_code nulls last, center nulls last), account_code, account_name, center,
         case when side = 1 then amount else 0 end, case when side = 2 then amount else 0 end, description
  from (
    select 1 as side, debit_account as account_code, min(debit_name) as account_name, center, sum(amount) as amount,
           string_agg(distinct description, ' · ') as description
      from _ae group by debit_account, center
    union all
    select 2, credit_account, min(credit_name), null, sum(amount), p_desc
      from _ae group by credit_account
  ) x where amount <> 0;

  select string_agg(distinct product_code, ', ') into miss from _ae where debit_account is null or credit_account is null;
  select coalesce(sum(debit), 0), coalesce(sum(credit), 0) into td, tc from public.accounting_entry_lines where entry_id = eid;
  update public.accounting_entries set
    total_debit = td, total_credit = tc,
    missing = case when miss is not null then 'Sin cuentas contables: ' || miss when td = 0 then 'Sin valor' end,
    status = case when miss is null and td > 0 and td = tc then 'listo' else 'incompleto' end
  where id = eid;
  return eid;
end $$;

create or replace function public.accounting_build_descargo(p_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare h public.feed_issues; lns jsonb; ha record; lbl text;
begin
  select * into h from public.feed_issues where id = p_id;
  if not found then return null; end if;
  if h.status = 'anulado' then
    update public.accounting_entries set status = 'anulado', updated_at = now()
     where company_id = h.company_id and connection_id = h.connection_id and source = 'descargo' and source_id = p_id and exported_at is null;
    return null;
  end if;
  if h.status not in ('confirmado', 'contabilizado') then return null; end if;
  select * into ha from public.harvest_accounts(h.company_id, h.connection_id);
  lbl := public.feed_issue_label(h.doc_number, h.doc_prefix);
  select coalesce(jsonb_agg(jsonb_build_object(
           'product_code', l.item_code,
           'center', case when l.cycle_id is not null then public.stage_center_code(l.cycle_id, l.phase_code) end,
           'amount', l.subtotal,
           'debit_account', case when l.cycle_id is not null then ha.animals end,
           'debit_name', case when l.cycle_id is not null then ha.animals_name end,
           'description', case when l.cycle_id is null then 'Prorratea · ' || l.item_name else coalesce(f.name || ' ', '') || p.name end)), '[]')
    into lns
    from public.feed_issue_lines l
    left join public.cycles c on c.id = l.cycle_id
    left join public.ponds p on p.id = c.pond_id
    left join public.farms f on f.id = p.farm_id
   where l.issue_id = p_id;
  return public.accounting_write_entry(h.company_id, 'descargo', p_id, h.date, lbl,
    'Descargo ' || lbl || coalesce(' · ' || nullif(trim(h.reference), ''), ''), 'descargo', lns, h.connection_id);
end $$;

create or replace function public.accounting_build_siembra(cyid uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare c record; label text; ha record; conn_id uuid;
begin
  select cy.*, p.name as pond_name, f.name as farm_name into c
    from public.cycles cy join public.ponds p on p.id = cy.pond_id left join public.farms f on f.id = p.farm_id
   where cy.id = cyid;
  if not found or c.larvae_item_code is null then return null; end if;
  conn_id := coalesce(c.larvae_connection_id, public.default_connection_id(c.company_id));
  select * into ha from public.harvest_accounts(c.company_id, conn_id);
  label := coalesce(c.farm_name || ' ', '') || c.pond_name;
  return public.accounting_write_entry(c.company_id, 'siembra', cyid, c.stocking_date, 'Siembra ' || c.pond_name,
    'Siembra ' || label || coalesce(' · ' || c.larvae_item_name, ''), 'siembra',
    jsonb_build_array(jsonb_build_object('product_code', c.larvae_item_code, 'center', public.stage_center_code(cyid, '20'),
                                         'amount', c.larvae_cost, 'description', 'Siembra ' || label,
                                         'debit_account', ha.animals, 'debit_name', ha.animals_name)), conn_id);
end $$;

create or replace function public.accounting_build_harvest(hid uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare h public.harvests; a record; inv text; invn text; label text; lbl text; lns jsonb; miss text;
begin
  select * into h from public.harvests where id = hid;
  if not found then return null; end if;
  if h.legacy or h.voided_at is not null then
    if h.voided_at is not null then
      update public.accounting_entries set status = 'anulado', updated_at = now()
       where company_id = h.company_id and connection_id = h.connection_id and source = 'cosecha' and source_id = hid and exported_at is null;
    end if;
    return null;
  end if;
  select * into a from public.harvest_accounts(h.company_id, h.connection_id);
  inv := case when h.presentation = 'cola' then a.cola else a.entero end;
  invn := case when h.presentation = 'cola' then a.cola_name else a.entero_name end;
  select coalesce(f.name || ' ', '') || p.name into label
    from public.cycles y join public.ponds p on p.id = y.pond_id left join public.farms f on f.id = p.farm_id where y.id = h.cycle_id;
  lbl := public.harvest_label(h.doc_number, h.doc_prefix);

  select jsonb_build_array(jsonb_build_object('account', inv, 'name', invn, 'center', public.corrida_centro(h.cycle_id, '40'),
           'debit', greatest(coalesce(h.cost, 0), 0), 'credit', greatest(-coalesce(h.cost, 0), 0),
           'description', 'Cosecha ' || label || ' · ' || to_char(h.pounds, 'FM999G999G990D00') || ' lb'))
         || coalesce((
           select jsonb_agg(x.line order by x.ord, x.grp, x.acct)
           from (
             select 1 as ord, l.stage as grp, r.account as acct,
                    jsonb_build_object('account', r.account, 'name', r.name, 'center', public.corrida_centro(h.cycle_id, l.stage),
                      'debit', greatest(-r.amount, 0), 'credit', greatest(r.amount, 0),
                      'description', 'Costo de la corrida, etapa ' || l.stage) as line
               from public.harvest_cost_lines l,
                    lateral public.corrida_reparto(h.cycle_id, l.stage, l.amount, a.animals, a.animals_name, h.connection_id) r
              where l.harvest_id = hid and l.stage <> 'cif'
             union all
             select 2 as ord, coalesce(c.erp_code, c.path, 'cif') as grp, a.animals as acct,
                    jsonb_build_object('account', a.animals, 'name', a.animals_name, 'center', coalesce(c.erp_code, c.path),
                      'debit', greatest(-l.amount, 0), 'credit', greatest(l.amount, 0),
                      'description', 'CIF absorbido · ' || coalesce(c.name, '901–905')) as line
               from public.harvest_cost_lines l
               left join public.cost_centers c on c.id = l.center_id
              where l.harvest_id = hid and l.stage = 'cif'
           ) x
         ), '[]')
    into lns;

  miss := case when coalesce(h.cost, 0) = 0 then 'La corrida no tiene costos cargados en esta conexión' end;
  return public.accounting_put_entry(h.company_id, 'cosecha', hid, h.date, lbl,
    'Cosecha ' || label || ' · ' || coalesce(h.harvest_type, 'final')
      || case when h.harvest_type = 'raleo' and h.cost_pct is not null
              then ' · ' || to_char(h.cost_pct * 100, 'FM990D00') || ' % de la biomasa' else '' end
      || ' · ' || to_char(h.pounds, 'FM999G999G990D00') || ' lb ' || coalesce(h.presentation, 'entero')
      || case when h.emergency then ' · emergencia' else '' end,
    lns, miss, h.connection_id);
end $$;

create or replace function public.accounting_build_prorrateo(pid uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare t public.prorrateos; eid uuid; ex timestamptz; td numeric; tc numeric; miss text; label text; descr text; ca text; cn text; n int;
begin
  select * into t from public.prorrateos where id = pid;
  if not found then return null; end if;
  select id, exported_at into eid, ex
    from public.accounting_entries
   where company_id = t.company_id and connection_id = t.connection_id and source = 'prorrateo' and source_id = pid;
  if ex is not null then return eid; end if;
  if t.status = 'anulado' then
    update public.accounting_entries set status = 'anulado', updated_at = now() where id = eid;
    return eid;
  end if;
  label := public.format_doc_label(t.doc_prefix, 'PRO', t.doc_number);
  if t.destino = 'cif' then
    select count(distinct center_id) into n from public.prorrateo_lineas where prorrateo_id = pid;
    descr := 'Prorrateo ' || label || ' · a costos indirectos (CIF) · ' || case t.basis when 'hectareas' then 'por hectáreas' when 'hectareas_dia' then 'por hectáreas-día'
               when 'dias' then 'por días de corrida' when 'kg_alimento' then 'por kg de alimento' when 'muestreos' then 'por muestreos'
               else 'en partes iguales' end
             || ' · ' || coalesce((select name from public.farms where id = t.farm_id), 'todas las camaroneras')
             || ' · ' || n || case when n = 1 then ' centro' else ' centros' end;
  else
    descr := 'Prorrateo ' || label || ' · ' || case t.basis when 'hectareas' then 'por hectáreas' when 'hectareas_dia' then 'por hectáreas-día'
               when 'dias' then 'por días de corrida' when 'kg_alimento' then 'por kg de alimento' when 'muestreos' then 'por muestreos'
               else 'en partes iguales' end
             || ' · ' || coalesce((select name from public.farms where id = t.farm_id), 'todas las camaroneras')
             || ' · ' || (select count(distinct cycle_id) from public.prorrateo_lineas where prorrateo_id = pid) || ' corridas';
  end if;
  descr := descr || coalesce(' · ' || nullif(trim(t.note), ''), '');
  if eid is null then
    insert into public.accounting_entries(company_id, connection_id, source, source_id, date, doc, description)
      values (t.company_id, t.connection_id, 'prorrateo', pid, t.date, label, descr) returning id into eid;
  else
    update public.accounting_entries set date = t.date, doc = label, description = descr, updated_at = now() where id = eid;
    delete from public.accounting_entry_lines where entry_id = eid;
  end if;

  select nullif(trim(prorrateo_account), ''), prorrateo_account_name into ca, cn
    from public.erp_connection_settings
   where company_id = t.company_id and connection_id = t.connection_id;
  if ca is null then ca := '1.2.03.01.001'; cn := coalesce(cn, 'ANIMALES VIVOS EN CRECIMIENTO'); end if;

  drop table if exists _pr;
  create temp table _pr on commit drop as
    select l.amount, l.cycle_id, l.center_id, i.item_name, a.debit_account, a.debit_name,
           case when l.center_id is not null then (select coalesce(c.erp_code, c.path) from public.cost_centers c where c.id = l.center_id)
                else public.stage_center_code(l.cycle_id, t.stage) end as center
      from public.prorrateo_lineas l
      join public.feed_issue_lines i on i.id = l.issue_line_id
      left join lateral public.product_account_for(t.company_id, i.item_code, 'descargo', t.connection_id) a on true
     where l.prorrateo_id = pid and l.amount <> 0;

  insert into public.accounting_entry_lines(entry_id, company_id, connection_id, line_no, account_code, account_name, cost_center_code, debit, credit, description)
  select eid, t.company_id, t.connection_id, row_number() over (order by side, acct nulls last, center nulls last), acct, nm, center,
         case when side = 1 then amt else 0 end, case when side = 2 then amt else 0 end, d
  from (
    select 1 as side, ca as acct, cn as nm, center, sum(amount) as amt,
           case when t.destino = 'cif' then 'Prorrateo a CIF · ' else 'Prorrateo · ' end || string_agg(distinct item_name, ', ') as d
      from _pr group by center
    union all
    select 2, debit_account, min(debit_name), null, sum(amount), descr from _pr group by debit_account
  ) x where amt <> 0;

  select string_agg(distinct item_name, ', ') into miss from _pr where debit_account is null;
  select coalesce(sum(debit), 0), coalesce(sum(credit), 0) into td, tc from public.accounting_entry_lines where entry_id = eid;
  update public.accounting_entries set total_debit = td, total_credit = tc,
    missing = case when miss is not null then 'Sin cuentas contables: ' || miss when td = 0 then 'Sin valor' end,
    status = case when miss is null and td > 0 and td = tc then 'listo' else 'incompleto' end, updated_at = now()
  where id = eid;
  return eid;
end $$;

create or replace function public.accounting_build_valor_razonable(vid uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v public.valuaciones_nic41; prev public.valuaciones_nic41;
  a record; eid uuid; ex timestamptz; td numeric; tc numeric;
  label text; prev_label text; descr text;
begin
  select * into v from public.valuaciones_nic41 where id = vid;
  if not found then return null; end if;
  select id, exported_at into eid, ex
    from public.accounting_entries
   where company_id = v.company_id and connection_id = v.connection_id and source = 'valor_razonable' and source_id = vid;
  if ex is not null then return eid; end if;
  if v.status = 'anulado' then
    update public.accounting_entries set status = 'anulado', updated_at = now() where id = eid;
    return eid;
  end if;

  select * into a from public.vr_accounts(v.company_id, v.connection_id);
  label := public.format_doc_label(v.doc_prefix, 'VRN', v.doc_number);
  if v.reverses_id is not null then
    select * into prev from public.valuaciones_nic41 where id = v.reverses_id;
    prev_label := public.format_doc_label(prev.doc_prefix, 'VRN', prev.doc_number);
  end if;

  descr := 'Ajuste Valor Razonable NIC 41 ' || label
           || case when prev_label is not null then ' (reversa ' || prev_label || ')' else '' end
           || coalesce(' · ' || nullif(trim(v.note), ''), '');

  if eid is null then
    insert into public.accounting_entries(company_id, connection_id, source, source_id, date, doc, description)
      values (v.company_id, v.connection_id, 'valor_razonable', vid, v.date, label, descr) returning id into eid;
  else
    update public.accounting_entries set date = v.date, doc = label, description = descr, updated_at = now() where id = eid;
    delete from public.accounting_entry_lines where entry_id = eid;
  end if;

  insert into public.accounting_entry_lines(entry_id, company_id, connection_id, line_no, account_code, account_name, cost_center_code, debit, credit, description)
  select eid, v.company_id, v.connection_id, row_number() over (order by grp, ord, center nulls last, side), acct, nm, center, deb, cred, d
  from (
    select 1 as grp, 1 as ord, 1 as side,
           case when l.adjustment > 0 then a.gain else a.asset end as acct,
           case when l.adjustment > 0 then a.gain_name else a.asset_name end as nm,
           l.center_code as center, abs(l.adjustment) as deb, 0::numeric as cred,
           'Reverso ' || prev_label || ' · ' || l.pond_label as d
      from public.valuacion_nic41_lineas l
     where v.reverses_id is not null and l.valuacion_id = v.reverses_id and l.adjustment <> 0
    union all
    select 1 as grp, 1 as ord, 2 as side,
           case when l.adjustment > 0 then a.asset else a.loss end as acct,
           case when l.adjustment > 0 then a.asset_name else a.loss_name end as nm,
           l.center_code as center, 0::numeric as deb, abs(l.adjustment) as cred,
           'Reverso ' || prev_label || ' · ' || l.pond_label as d
      from public.valuacion_nic41_lineas l
     where v.reverses_id is not null and l.valuacion_id = v.reverses_id and l.adjustment <> 0
    union all
    select 2 as grp, case when l.adjustment > 0 then 1 else 2 end as ord, 1 as side,
           case when l.adjustment > 0 then a.asset else a.loss end as acct,
           case when l.adjustment > 0 then a.asset_name else a.loss_name end as nm,
           l.center_code as center, abs(l.adjustment) as deb, 0::numeric as cred,
           l.pond_label || ' - Ajuste NIC 41 (' || case when l.adjustment > 0 then 'Ganancia' else 'Pérdida' end || ')'
             || coalesce(' · ' || nullif(trim(l.note), ''), '') as d
      from public.valuacion_nic41_lineas l where l.valuacion_id = vid and l.adjustment <> 0
    union all
    select 2 as grp, case when l.adjustment > 0 then 1 else 2 end as ord, 2 as side,
           case when l.adjustment > 0 then a.gain else a.asset end as acct,
           case when l.adjustment > 0 then a.gain_name else a.asset_name end as nm,
           l.center_code as center, 0::numeric as deb, abs(l.adjustment) as cred,
           l.pond_label || ' - Ajuste NIC 41 (' || case when l.adjustment > 0 then 'Ganancia' else 'Pérdida' end || ')'
             || coalesce(' · ' || nullif(trim(l.note), ''), '') as d
      from public.valuacion_nic41_lineas l where l.valuacion_id = vid and l.adjustment <> 0
  ) x;

  select coalesce(sum(debit), 0), coalesce(sum(credit), 0) into td, tc from public.accounting_entry_lines where entry_id = eid;
  update public.accounting_entries set
    total_debit = td, total_credit = tc,
    missing = case when td = 0 then 'Sin valor' end,
    status = case when td > 0 and td = tc then 'listo' else 'incompleto' end,
    updated_at = now()
  where id = eid;
  return eid;
end $$;

create or replace function public.accounting_build_transfer(tid uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare t public.bio_transfers; s record; eid uuid; ex timestamptz; td numeric; tc numeric; miss text; label text;
begin
  select * into t from public.bio_transfers where id = tid;
  if not found then return null; end if;
  select id, exported_at into eid, ex
    from public.accounting_entries
   where company_id = t.company_id and connection_id = t.connection_id and source = 'transferencia' and source_id = tid;
  if ex is not null then return eid; end if;
  if t.status = 'anulada' then
    update public.accounting_entries set status = 'anulado', updated_at = now() where id = eid;
    return eid;
  end if;
  label := public.format_doc_label(t.doc_prefix, 'TRB', t.doc_number);
  if eid is null then
    insert into public.accounting_entries(company_id, connection_id, source, source_id, date, doc, description)
      values (t.company_id, t.connection_id, 'transferencia', tid, t.date, label, 'Transferencia biológica ' || label) returning id into eid;
  else
    update public.accounting_entries set date = t.date, doc = label, description = 'Transferencia biológica ' || label, updated_at = now() where id = eid;
    delete from public.accounting_entry_lines where entry_id = eid;
  end if;
  select nullif(trim(transfer_debit_account), '') as da, transfer_debit_name as dn,
         nullif(trim(transfer_credit_account), '') as ca, transfer_credit_name as cn
    into s from public.erp_connection_settings where company_id = t.company_id and connection_id = t.connection_id;
  if not found then
    select '1.2.03.01.002' as da, 'RECEPCION DE JUVENILES' as dn, '1.2.03.01.003' as ca, 'LIQUIDACION Y TRANSFERENCIA BIOLOGICA' as cn into s;
  end if;
  insert into public.accounting_entry_lines(entry_id, company_id, connection_id, line_no, account_code, account_name, cost_center_code, debit, credit, description)
  select eid, t.company_id, t.connection_id, row_number() over (order by side, center), acct, nm, center,
         case when side = 1 then amt else 0 end, case when side = 2 then amt else 0 end, descr
  from (
    select 1 as side, s.da as acct, s.dn as nm, public.stage_center_code(l.dest_cycle_id, '20') as center, sum(l.cost) as amt,
           'Recepción de juveniles · ' || string_agg(distinct public.cost_pond_label(po.pond_id), ', ') as descr
      from public.bio_transfer_lines l join public.cycles po on po.id = l.origin_cycle_id
     where l.transfer_id = tid group by l.dest_cycle_id
    union all
    select 2, s.ca, s.cn, public.stage_center_code(l.origin_cycle_id, '40'), sum(l.cost),
           'Transferencia biológica · ' || string_agg(distinct public.cost_pond_label(pd.pond_id), ', ')
      from public.bio_transfer_lines l join public.cycles pd on pd.id = l.dest_cycle_id
     where l.transfer_id = tid group by l.origin_cycle_id
  ) x where amt <> 0;
  miss := concat_ws(', ', case when s.da is null then 'recepción de juveniles' end, case when s.ca is null then 'liquidación y transferencia biológica' end);
  select coalesce(sum(debit), 0), coalesce(sum(credit), 0) into td, tc from public.accounting_entry_lines where entry_id = eid;
  update public.accounting_entries set total_debit = td, total_credit = tc,
    missing = case when miss <> '' then 'Sin cuentas contables de transferencia: ' || miss when td = 0 then 'Sin valor' end,
    status = case when miss = '' and td > 0 and td = tc then 'listo' else 'incompleto' end,
    updated_at = now()
  where id = eid;
  return eid;
end $$;

create or replace function public.accounting_build_ajuste(aid uuid)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare t public.corrida_ajustes; a record; label text; lbl text; ca text; cn text; cc text; descr text; lns jsonb; miss text; final_ok boolean;
begin
  select * into t from public.corrida_ajustes where id = aid;
  if not found then return null; end if;
  if t.status = 'anulado' then
    update public.accounting_entries set status = 'anulado', updated_at = now()
     where company_id = t.company_id and connection_id = t.connection_id and source = 'ajuste_corrida' and source_id = aid and exported_at is null;
    return null;
  end if;
  select * into a from public.harvest_accounts(t.company_id, t.connection_id);
  select coalesce(f.name || ' ', '') || p.name into label
    from public.cycles y join public.ponds p on p.id = y.pond_id left join public.farms f on f.id = p.farm_id where y.id = t.cycle_id;
  if t.kind = 'mortalidad' then
    lbl := public.format_doc_label(t.doc_prefix, 'MOR', t.doc_number);
    ca := a.mortality; cn := a.mortality_name; cc := public.corrida_centro(t.cycle_id, '90');
    descr := 'Mortalidad anormal ' || label || ' · ' || to_char(coalesce(t.pct, 0) * 100, 'FM990D00') || ' % de la población'
             || coalesce(' · ' || nullif(trim(t.reason), ''), '');
  else
    final_ok := exists (select 1 from public.harvests where cycle_id = t.cycle_id and connection_id = t.connection_id and voided_at is null and not legacy and harvest_type = 'final');
    lbl := public.format_doc_label(t.doc_prefix, 'CIE', t.doc_number);
    cc := public.corrida_centro(t.cycle_id, '50');
    if final_ok then
      ca := a.close; cn := a.close_name;
      miss := case when ca is null then 'Elige la cuenta de costo de ventas del ajuste de cierre en Configuración ERP' end;
      descr := 'Cierre ' || label || ' · costos llegados después de la cosecha final';
    else
      ca := a.mortality; cn := a.mortality_name;
      descr := 'Cierre ' || label || ' · corrida sin cosecha final: saldo a pérdida';
    end if;
  end if;
  select jsonb_build_array(jsonb_build_object('account', ca, 'name', cn, 'center', cc,
           'debit', greatest(t.amount, 0), 'credit', greatest(-t.amount, 0), 'description', descr))
         || coalesce(jsonb_agg(jsonb_build_object('account', r.account, 'name', r.name, 'center', public.corrida_centro(t.cycle_id, l.stage),
              'debit', greatest(-r.amount, 0), 'credit', greatest(r.amount, 0),
              'description', 'Costo de la corrida, etapa ' || l.stage) order by l.stage, r.account), '[]')
    into lns
    from public.corrida_ajuste_lineas l, lateral public.corrida_reparto(t.cycle_id, l.stage, l.amount, a.animals, a.animals_name, t.connection_id) r
   where l.ajuste_id = aid;
  return public.accounting_put_entry(t.company_id, 'ajuste_corrida', aid, t.date, lbl, descr, lns, miss, t.connection_id);
end $$;

drop function if exists public.accounting_rebuild(uuid, date, date, text[]);
create or replace function public.accounting_rebuild(cid uuid, d1 date, d2 date, p_sources text[] default null, p_connection uuid default null)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  conn_id uuid := coalesce(p_connection, public.default_connection_id(cid));
  r record; n int := 0;
begin
  if not public.is_admin(cid) or not public.user_has_connection(cid, conn_id, auth.uid()) then
    raise exception 'Solo la administración puede generar diarios' using errcode = '42501';
  end if;

  if p_sources is null or 'descargo' = any(p_sources) then
    for r in
      select fi.id from public.feed_issues fi
       where fi.company_id = cid and fi.connection_id = conn_id and fi.date between d1 and d2 and fi.status <> 'borrador'
         and not exists (select 1 from public.accounting_entries ae where ae.company_id = cid and ae.connection_id = conn_id and ae.source = 'descargo' and ae.source_id = fi.id and ae.exported_at is not null)
       order by fi.date, fi.doc_number
    loop perform public.accounting_build_descargo(r.id); n := n + 1; end loop;
  end if;

  if p_sources is null or 'siembra' = any(p_sources) then
    for r in
      select y.id from public.cycles y
       where y.company_id = cid and coalesce(y.larvae_connection_id, public.default_connection_id(cid)) = conn_id
         and y.stocking_date between d1 and d2 and y.larvae_item_code is not null
         and not exists (select 1 from public.accounting_entries ae where ae.company_id = cid and ae.connection_id = conn_id and ae.source = 'siembra' and ae.source_id = y.id and ae.exported_at is not null)
    loop perform public.accounting_build_siembra(r.id); n := n + 1; end loop;
  end if;

  if p_sources is null or 'transferencia' = any(p_sources) then
    for r in
      select bt.id from public.bio_transfers bt
       where bt.company_id = cid and bt.connection_id = conn_id and bt.date between d1 and d2
         and not exists (select 1 from public.accounting_entries ae where ae.company_id = cid and ae.connection_id = conn_id and ae.source = 'transferencia' and ae.source_id = bt.id and ae.exported_at is not null)
       order by bt.date, bt.doc_number
    loop perform public.accounting_build_transfer(r.id); n := n + 1; end loop;
  end if;

  if p_sources is null or 'prorrateo' = any(p_sources) then
    for r in
      select pr.id from public.prorrateos pr
       where pr.company_id = cid and pr.connection_id = conn_id and pr.date between d1 and d2
         and not exists (select 1 from public.accounting_entries ae where ae.company_id = cid and ae.connection_id = conn_id and ae.source = 'prorrateo' and ae.source_id = pr.id and ae.exported_at is not null)
       order by pr.date, pr.doc_number
    loop perform public.accounting_build_prorrateo(r.id); n := n + 1; end loop;
  end if;

  if p_sources is null or 'cosecha' = any(p_sources) then
    for r in
      select h.id from public.harvests h
       where h.company_id = cid and h.connection_id = conn_id and h.date between d1 and d2 and (not h.legacy or h.voided_at is not null)
         and not exists (select 1 from public.accounting_entries ae where ae.company_id = cid and ae.connection_id = conn_id and ae.source = 'cosecha' and ae.source_id = h.id and ae.exported_at is not null)
       order by h.date, h.created_at
    loop perform public.accounting_build_harvest(r.id); n := n + 1; end loop;
  end if;

  if p_sources is null or 'ajuste_corrida' = any(p_sources) then
    for r in
      select ca.id from public.corrida_ajustes ca
       where ca.company_id = cid and ca.connection_id = conn_id and ca.date between d1 and d2
         and not exists (select 1 from public.accounting_entries ae where ae.company_id = cid and ae.connection_id = conn_id and ae.source = 'ajuste_corrida' and ae.source_id = ca.id and ae.exported_at is not null)
    loop perform public.accounting_build_ajuste(r.id); n := n + 1; end loop;
  end if;

  if p_sources is null or 'valor_razonable' = any(p_sources) then
    for r in
      select v.id from public.valuaciones_nic41 v
       where v.company_id = cid and v.connection_id = conn_id and v.date between d1 and d2
         and not exists (select 1 from public.accounting_entries ae where ae.company_id = cid and ae.connection_id = conn_id and ae.source = 'valor_razonable' and ae.source_id = v.id and ae.exported_at is not null)
       order by v.date, v.doc_number
    loop perform public.accounting_build_valor_razonable(r.id); n := n + 1; end loop;
  end if;

  return n;
end $$;

-- Diarios enviados al ERP (erp_journals) con Firewall Lógico estricto
drop function if exists public.erp_journal_next_part(uuid, text, text);
create or replace function public.erp_journal_next_part(p_company uuid, p_month text, p_source text, p_connection uuid default null)
returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case when public.is_member(p_company)
    then coalesce((
      select max(part) from public.erp_journals
       where company_id = p_company
         and connection_id = coalesce(p_connection, public.default_connection_id(p_company))
         and month = p_month and source = p_source
    ), 0) + 1 end;
$$;

drop function if exists public.erp_journal_record(uuid, text, text, integer, text, text, text, text, numeric, integer, text, uuid[], jsonb);
create or replace function public.erp_journal_record(
  p_company uuid, p_month text, p_source text, p_part integer, p_referencia text, p_tidu text,
  p_code text, p_status text, p_total numeric, p_lines integer, p_message text,
  p_entries uuid[], p_info jsonb default null, p_connection uuid default null
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  conn_id uuid := coalesce(p_connection, public.default_connection_id(p_company));
  jid uuid; n int; bad_id uuid; bad_conn uuid;
begin
  if not public.is_admin(p_company) or not public.user_has_connection(p_company, conn_id, auth.uid()) then
    raise exception 'Solo la administración con acceso a esta conexión puede enviar diarios al ERP' using errcode = '42501';
  end if;

  -- Firewall Lógico: impedir vincular cualquier asiento contable de otra conexión.
  select id, connection_id into bad_id, bad_conn
    from public.accounting_entries
   where company_id = p_company and id = any(p_entries) and connection_id is distinct from conn_id
   limit 1;
  if found then
    perform public.log_erp_firewall_violation(p_company, 'diarios_erp', 'erp_journal_record', 'accounting_entries', bad_id, bad_conn, conn_id, conn_id, 'Intento de registrar diario con asientos de otra conexión');
    raise exception 'Firewall ERP: uno o más diarios pertenecen a otra conexión y fueron bloqueados' using errcode = '23514';
  end if;

  insert into public.erp_journals (company_id, connection_id, month, source, part, referencia, tidu, asto_code, status, total, lines, message, info)
  values (p_company, conn_id, p_month, p_source, p_part, p_referencia, p_tidu, p_code, p_status, p_total, p_lines, p_message, p_info)
  on conflict (company_id, connection_id, referencia) do update
     set asto_code = excluded.asto_code, status = excluded.status, message = excluded.message,
         info = coalesce(excluded.info, public.erp_journals.info)
  returning id into jid;

  update public.accounting_entries
     set exported_at = coalesce(exported_at, now()), erp_journal_id = jid
   where company_id = p_company and connection_id = conn_id and id = any(p_entries) and status = 'listo' and exported_at is null;
  get diagnostics n = row_count;
  return n;
end $$;

drop function if exists public.erp_journal_set_info(uuid, text, jsonb);
create or replace function public.erp_journal_set_info(p_company uuid, p_code text, p_info jsonb, p_connection uuid default null)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare conn_id uuid := coalesce(p_connection, public.default_connection_id(p_company));
begin
  if not public.is_admin(p_company) or not public.user_has_connection(p_company, conn_id, auth.uid()) then
    raise exception 'Solo la administración' using errcode = '42501';
  end if;
  update public.erp_journals set info = p_info
   where company_id = p_company and connection_id = conn_id and asto_code = p_code;
end $$;

drop function if exists public.erp_journal_void(uuid, uuid, text);
create or replace function public.erp_journal_void(p_company uuid, p_journal uuid, p_message text default null, p_connection uuid default null)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  conn_id uuid := coalesce(p_connection, public.default_connection_id(p_company));
  j public.erp_journals; n int;
begin
  if not public.is_admin(p_company) or not public.user_has_connection(p_company, conn_id, auth.uid()) then
    raise exception 'Solo la administración puede anular asientos en el ERP' using errcode = '42501';
  end if;
  select * into j from public.erp_journals where company_id = p_company and id = p_journal for update;
  if not found then return 0; end if;
  if j.connection_id is distinct from conn_id then
    perform public.log_erp_firewall_violation(p_company, 'diarios_erp', 'erp_journal_void', 'erp_journals', j.id, j.connection_id, conn_id, conn_id, 'Intento de anular asiento ERP desde otra conexión');
    raise exception 'Firewall ERP: este asiento pertenece a otra conexión' using errcode = '23514';
  end if;
  update public.erp_journals
     set status = 'anulado', voided_at = now(), voided_by = auth.uid(), message = coalesce(p_message, message),
         referencia = referencia || ' · ANULADO ' || to_char(now(), 'YYYYMMDDHH24MISS'),
         info = coalesce(info, '{}'::jsonb) || jsonb_build_object('estado', 'AN', 'estado_nombre', 'Anulado')
   where company_id = p_company and connection_id = conn_id and id = p_journal and status <> 'anulado';
  if not found then return 0; end if;
  update public.accounting_entries set exported_at = null
   where company_id = p_company and connection_id = conn_id and erp_journal_id = p_journal and exported_at is not null;
  get diagnostics n = row_count;
  return n;
end $$;

-- =====================================================================
-- 9. Consultas de Costos y Cuadre (Segregado si p_connection IS NOT NULL,
--    Consolidado AZ + PL si p_connection IS NULL)
-- =====================================================================
drop function if exists public.cost_center_sums(uuid, date);
create or replace function public.cost_center_sums(cid uuid, p date, p_connection uuid default null)
returns table(cost_center_id uuid, period_amount numeric, total_amount numeric)
language sql
stable
set search_path = public, pg_temp
as $$
  select m.cost_center_id,
         coalesce(sum(m.amount) filter (where m.period = public.cost_period(p)), 0),
         coalesce(sum(m.amount) filter (where m.period <= public.cost_period(p)), 0)
  from public.cost_movements m
  where m.company_id = cid
    and (p_connection is null or m.connection_id = p_connection)
  group by m.cost_center_id;
$$;

drop function if exists public.cost_element_sums(uuid, text, date);
create or replace function public.cost_element_sums(cid uuid, branch text, p date, p_connection uuid default null)
returns table(cost_element_id uuid, period_amount numeric, total_amount numeric)
language sql
stable
set search_path = public, pg_temp
as $$
  select m.cost_element_id,
         coalesce(sum(m.amount) filter (where m.period = public.cost_period(p)), 0),
         coalesce(sum(m.amount) filter (where m.period <= public.cost_period(p)), 0)
  from public.cost_movements m join public.cost_centers c on c.id = m.cost_center_id
  where m.company_id = cid
    and (p_connection is null or m.connection_id = p_connection)
    and (branch is null or c.path = branch or c.path like branch || '.%')
  group by m.cost_element_id;
$$;

drop function if exists public.cycle_accumulated_cost(uuid);
create or replace function public.cycle_accumulated_cost(cyid uuid, p_connection uuid default null)
returns numeric
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(sum(m.amount), 0)
    from public.cost_centers k
    join public.cost_centers c
      on c.company_id = k.company_id
     and c.path ~>=~ k.path and c.path ~<~ (k.path || '/')
     and (c.path = k.path or c.path like k.path || '.%')
    join public.cost_movements m on m.cost_center_id = c.id
   where k.cycle_id = cyid
     and (p_connection is null or m.connection_id = p_connection)
$$;

drop function if exists public.cycles_indirect_cost(uuid[]);
create or replace function public.cycles_indirect_cost(p_cycles uuid[], p_connection uuid default null)
returns table(cycle_id uuid, total numeric)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select y.id,
         coalesce((
           select sum(m.amount)
             from public.cost_movements m
             join public.cost_centers c on c.id = m.cost_center_id
            where m.company_id = y.company_id and c.company_id = y.company_id
              and m.source_type = 'prorrateo'
              and (p_connection is null or m.connection_id = p_connection)
              and c.path ~>=~ cc.path and c.path ~<~ (cc.path || '/')
              and (c.path = cc.path or c.path like cc.path || '.%')
         ), 0)
    from public.cycles y
    join public.cost_centers cc on cc.cycle_id = y.id
   where y.id = any(p_cycles) and public.is_member(y.company_id)
$$;

drop function if exists public.cycles_ledger_cost(uuid[]);
create or replace function public.cycles_ledger_cost(p_cycles uuid[], p_connection uuid default null)
returns table(cycle_id uuid, total numeric)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select y.id,
         coalesce((
           select sum(m.amount)
             from public.cost_centers c
             join public.cost_movements m on m.cost_center_id = c.id
            where c.company_id = y.company_id
              and (p_connection is null or m.connection_id = p_connection)
              and c.path ~>=~ k.path and c.path ~<~ (k.path || '/')
              and (c.path = k.path or c.path like k.path || '.%')
         ), 0)
         + coalesce((
           select sum(l.amount)
             from public.harvests h
             join public.harvest_cost_lines l on l.harvest_id = h.id
            where h.cycle_id = y.id and h.voided_at is null and not h.legacy and l.stage = 'cif'
              and (p_connection is null or h.connection_id = p_connection)
         ), 0)
    from public.cycles y
    join public.cost_centers k on k.cycle_id = y.id
   where y.id = any(p_cycles) and public.is_member(y.company_id)
$$;

drop function if exists public.cuadre_libro(uuid, date);
create or replace function public.cuadre_libro(cid uuid, hasta date, p_connection uuid default null)
returns table(farm_id uuid, kind text, saldo numeric)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with farms as (select f.farm_id, f.path from public.cost_centers f where f.company_id = cid and f.farm_id is not null),
  corr as (
    select k.path, p.kind from public.cost_centers k join public.cycles y on y.id = k.cycle_id join public.ponds p on p.id = y.pond_id
     where k.company_id = cid
  ),
  m as (
    select c.path, sum(mv.amount) as saldo
      from public.cost_movements mv join public.cost_centers c on c.id = mv.cost_center_id
     where mv.company_id = cid and mv.date <= hasta and public.is_admin(cid)
       and (p_connection is null or mv.connection_id = p_connection)
     group by c.path
  ),
  base as (
    select fm.farm_id,
           case when pc.kind = 'precriadero' then 'precriaderos'
                when pc.path is not null then 'corridas'
                when fm.path is not null and split_part(substr(m.path, length(fm.path) + 2), '.', 1) between '901' and '905' then 'indirectos'
                else 'otros' end as kind,
           m.saldo
      from m
      left join lateral (select corr.path, corr.kind from corr where m.path = corr.path or m.path like corr.path || '.%' limit 1) pc on true
      left join lateral (select farms.farm_id, farms.path from farms where m.path = farms.path or m.path like farms.path || '.%' limit 1) fm on true
  ),
  cif_abs as (
    select p.farm_id, sum(l.amount) as amt
      from public.harvest_cost_lines l
      join public.harvests h on h.id = l.harvest_id
      join public.cycles y on y.id = h.cycle_id
      join public.ponds p on p.id = y.pond_id
     where h.company_id = cid and h.voided_at is null and not h.legacy and l.stage = 'cif'
       and (p_connection is null or h.connection_id = p_connection)
       and h.date <= hasta and public.is_admin(cid)
     group by p.farm_id
  ),
  comb as (
    select farm_id, kind, saldo from base
    union all
    select farm_id, 'corridas', amt from cif_abs
    union all
    select farm_id, 'indirectos', -amt from cif_abs
  )
  select farm_id, kind, round(sum(saldo), 2)
    from comb
   group by 1, 2
  having round(sum(saldo), 2) <> 0
$$;

drop function if exists public.cuadre_fuera_corridas(uuid);
create or replace function public.cuadre_fuera_corridas(cid uuid, p_connection uuid default null)
returns table(code text, name text, kind text, saldo numeric)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with corr as (
    select k.path, p.kind
      from public.cost_centers k join public.cycles y on y.id = k.cycle_id join public.ponds p on p.id = y.pond_id
     where k.company_id = cid
  ),
  m as (
    select c.id, coalesce(c.erp_code, c.path) as code, c.name, c.kind, c.path, sum(mv.amount) as saldo
      from public.cost_movements mv join public.cost_centers c on c.id = mv.cost_center_id
     where mv.company_id = cid and public.is_admin(cid)
       and (p_connection is null or mv.connection_id = p_connection)
     group by c.id
  )
  select case when pc.path is not null then coalesce((select coalesce(k.erp_code, k.path) from public.cost_centers k where k.company_id = cid and k.path = pc.path), m.code) else m.code end,
         case when pc.path is not null then 'Pre-criadero · ' || coalesce((select k.name from public.cost_centers k where k.company_id = cid and k.path = pc.path), m.name) else m.name end,
         case when pc.path is not null then 'precriadero' else m.kind end,
         round(sum(m.saldo), 2)
    from m
    left join lateral (select corr.path, corr.kind from corr where m.path = corr.path or m.path like corr.path || '.%' limit 1) pc on true
   where pc.path is null or pc.kind = 'precriadero'
   group by 1, 2, 3
  having round(sum(m.saldo), 2) <> 0
   order by 1
$$;

drop function if exists public.cuadre_corridas(uuid[]);
create or replace function public.cuadre_corridas(p_cycles uuid[], p_connection uuid default null)
returns table(cycle_id uuid, cargado numeric, por_elemento jsonb, a_cosechas numeric, mortalidad numeric, cierre numeric, saldo numeric, diario_saldo numeric, diarios_incompletos integer, lineas_cosecha jsonb)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with y as (
    select y.id, y.company_id, k.id as center_id, k.path
      from public.cycles y join public.cost_centers k on k.cycle_id = y.id
     where y.id = any(p_cycles) and public.is_admin(y.company_id)
  ),
  centros as (
    select y.id as cycle_id, c.id as center_id, coalesce(c.erp_code, c.path) as code
      from y
      join public.cost_centers c
        on c.company_id = y.company_id
       and c.path ~>=~ y.path and c.path ~<~ (y.path || '/')
       and (c.path = y.path or c.path like y.path || '.%')
  ),
  mov_raw as (
    select ce.cycle_id, coalesce(e.code, 'SIN') as elemento, sum(m.amount) as amount
      from centros ce join public.cost_movements m on m.cost_center_id = ce.center_id
      left join public.cost_elements e on e.id = m.cost_element_id
     where p_connection is null or m.connection_id = p_connection
     group by ce.cycle_id, coalesce(e.code, 'SIN')
    union all
    select h.cycle_id, 'CIF' as elemento, sum(l.amount) as amount
      from public.harvests h join public.harvest_cost_lines l on l.harvest_id = h.id
     where h.cycle_id = any(p_cycles) and h.voided_at is null and not h.legacy and l.stage = 'cif'
       and (p_connection is null or h.connection_id = p_connection)
     group by h.cycle_id
    having sum(l.amount) <> 0
  ),
  mov as (select cycle_id, elemento, sum(amount) as amount from mov_raw group by 1, 2),
  cos as (
    select h.cycle_id, h.id as harvest_id, sum(l.amount) as amount
      from public.harvests h join public.harvest_cost_lines l on l.harvest_id = h.id
     where h.cycle_id = any(p_cycles) and h.voided_at is null and not h.legacy
       and (p_connection is null or h.connection_id = p_connection)
     group by h.cycle_id, h.id
  ),
  aj as (
    select a.cycle_id, a.kind, sum(l.amount) as amount
      from public.corrida_ajustes a join public.corrida_ajuste_lineas l on l.ajuste_id = a.id
     where a.cycle_id = any(p_cycles) and a.status = 'activo'
       and (p_connection is null or a.connection_id = p_connection)
     group by a.cycle_id, a.kind
  ),
  fuera as (
    select y.id as cycle_id, unnest(array[a.entero, a.cola, a.mortality, coalesce(a.close, '')]) as cuenta
      from y, lateral public.harvest_accounts(y.company_id, p_connection) a
  ),
  dia as (
    select y.id as cycle_id,
           sum(l.debit - l.credit) filter (where l.account_code is not null
             and l.account_code not in (select f.cuenta from fuera f where f.cycle_id = y.id)) as saldo,
           count(distinct e.id) filter (where e.status = 'incompleto')::int as incompletos
      from y
      join public.accounting_entry_lines l on l.company_id = y.company_id
       and (p_connection is null or l.connection_id = p_connection)
       and l.cost_center_code in (select ce.code from centros ce where ce.cycle_id = y.id)
      join public.accounting_entries e on e.id = l.entry_id and e.status <> 'anulado'
     group by y.id
  )
  select y.id,
         coalesce((select sum(amount) from mov where mov.cycle_id = y.id), 0),
         coalesce((select jsonb_object_agg(elemento, round(amount, 2)) from mov where mov.cycle_id = y.id), '{}'::jsonb),
         coalesce((select sum(amount) from cos where cos.cycle_id = y.id), 0),
         coalesce((select sum(amount) from aj where aj.cycle_id = y.id and aj.kind = 'mortalidad'), 0),
         coalesce((select sum(amount) from aj where aj.cycle_id = y.id and aj.kind = 'cierre'), 0),
         coalesce((select sum(s.saldo) from public.corrida_saldos(y.id, null, null, null, p_connection) s), 0),
         coalesce((select dia.saldo from dia where dia.cycle_id = y.id), 0),
         coalesce((select dia.incompletos from dia where dia.cycle_id = y.id), 0),
         coalesce((select jsonb_object_agg(cos.harvest_id, round(cos.amount, 2)) from cos where cos.cycle_id = y.id), '{}'::jsonb)
    from y
$$;

-- =====================================================================
-- 9B. Reparto de cuentas, Transferencias biológicas, Ajustes de corrida,
--     Guardas de período, API externa ERP e Historial por conexión
-- =====================================================================
drop function if exists public.centro_cuentas(uuid, text);
create or replace function public.centro_cuentas(cid uuid, p_code text, p_connection uuid default null)
returns table(account text, name text, share numeric)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with a as (select * from public.harvest_accounts(cid, p_connection)),
  x as (
    select l.account_code as account, max(l.account_name) as name, sum(l.debit - l.credit) as amt
      from public.accounting_entry_lines l
      join public.accounting_entries e on e.id = l.entry_id
     where e.company_id = cid and e.status <> 'anulado'
       and (p_connection is null or e.connection_id = p_connection)
       and e.source in ('descargo', 'siembra', 'prorrateo', 'transferencia')
       and l.account_code is not null and l.cost_center_code = p_code
       and l.account_code not in (select unnest(array[a.entero, a.cola, a.mortality, coalesce(a.close, '')]) from a)
     group by l.account_code
    having sum(l.debit - l.credit) > 0
  )
  select account, name, amt / sum(amt) over () from x
$$;

drop function if exists public.corrida_cuentas_etapa(uuid, text);
create or replace function public.corrida_cuentas_etapa(cyid uuid, p_stage text, p_connection uuid default null)
returns table(account text, name text, share numeric)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select * from public.centro_cuentas((select company_id from public.cycles where id = cyid), public.corrida_centro(cyid, p_stage), p_connection)
$$;

drop function if exists public.corrida_reparto(uuid, text, numeric, text, text);
create or replace function public.corrida_reparto(cyid uuid, p_stage text, amt numeric, def_account text, def_name text, p_connection uuid default null)
returns table(account text, name text, amount numeric)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare r record; tot numeric := 0; big text; bign text; bigv numeric := -1; parts jsonb := '[]';
begin
  for r in select * from public.corrida_cuentas_etapa(cyid, p_stage, p_connection) order by share desc, account loop
    parts := parts || jsonb_build_object('a', r.account, 'n', r.name, 'v', round(amt * r.share, 2));
    tot := tot + round(amt * r.share, 2);
    if r.share > bigv then big := r.account; bign := r.name; bigv := r.share; end if;
  end loop;
  if jsonb_array_length(parts) = 0 then
    return query select def_account, def_name, round(amt, 2);
    return;
  end if;
  return query
    select p->>'a', p->>'n', (p->>'v')::numeric + case when p->>'a' = big then round(amt, 2) - tot else 0 end
      from jsonb_array_elements(parts) p;
end $$;

create or replace function public.cost_movements_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare c record;
begin
  if tg_op in ('UPDATE','DELETE') then
    if not exists (select 1 from public.companies where id = old.company_id) then return old; end if;
    if not public.cost_period_is_open(old.company_id, old.period, old.connection_id) then
      raise exception 'El período % está cerrado en esta conexión. Corrige con un movimiento en un período abierto.', to_char(old.period, 'MM/YYYY')
        using errcode = 'P0001';
    end if;
    if tg_op = 'DELETE' then return old; end if;
  end if;
  new.period := public.cost_period(new.date);
  if new.connection_id is null then
    new.connection_id := public.default_connection_id(new.company_id);
  end if;
  if not public.cost_period_is_open(new.company_id, new.period, new.connection_id) then
    raise exception 'El período % está cerrado en esta conexión. Registra el costo en un período abierto.', to_char(new.period, 'MM/YYYY')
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

create or replace function public.cost_post_batch(bid uuid, doc text, err text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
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
  insert into public.cost_periods(company_id, connection_id, period, status, closed_at)
    values (b.company_id, b.connection_id, b.period, 'exportado', now())
  on conflict (company_id, connection_id, period) do update set status = 'exportado', closed_at = coalesce(cost_periods.closed_at, now());
  return jsonb_build_object('id', bid, 'status', 'contabilizado', 'erp_document_id', doc);
end $$;

create or replace function public.harvests_rules()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare f record;
begin
  if tg_op = 'INSERT' then
    new.legacy := false;
    if new.connection_id is null then
      new.connection_id := public.default_connection_id(new.company_id);
    end if;
  end if;
  if tg_op = 'UPDATE' then
    new.legacy := old.legacy;
    if not old.legacy and exists (select 1 from public.accounting_entries where source = 'cosecha' and source_id = old.id and exported_at is not null)
       and (new.date, new.pounds, new.harvest_type, new.avg_weight_g, new.population_est, new.presentation, new.voided_at is null, new.cycle_id)
           is distinct from (old.date, old.pounds, old.harvest_type, old.avg_weight_g, old.population_est, old.presentation, old.voided_at is null, old.cycle_id) then
      raise exception 'Esta cosecha ya está en un diario exportado: no se puede cambiar ni anular' using errcode = 'P0001';
    end if;
  end if;
  if new.legacy or new.voided_at is not null then return new; end if;
  if new.harvest_type is null then
    raise exception 'Elige el tipo de cosecha: raleo o final' using errcode = 'P0001';
  end if;
  new.presentation := coalesce(new.presentation, 'entero');
  select id, date, doc_number, doc_prefix into f from public.harvests
   where cycle_id = new.cycle_id and connection_id = new.connection_id
     and id <> new.id and voided_at is null and not legacy and harvest_type = 'final'
   limit 1;
  if found then
    if new.harvest_type = 'final' then
      raise exception 'La corrida ya tiene la cosecha final %', public.harvest_label(f.doc_number, f.doc_prefix) using errcode = 'P0001';
    elsif new.date > f.date then
      raise exception 'La cosecha final fue el %: no se puede registrar un raleo después', to_char(f.date, 'DD/MM/YYYY') using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;

create or replace function public.bio_transfer_create(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  cid uuid := (p->>'company_id')::uuid;
  conn_id uuid := coalesce(nullif(p->>'connection_id', '')::uuid, public.default_connection_id(cid));
  v_prefix text;
  d date := (p->>'date')::date;
  b text := coalesce(nullif(p->>'basis', ''), 'juveniles');
  tid uuid; doc int; label text; farm uuid; r record; o record; x record;
  total numeric; w numeric[]; amts numeric[]; ids uuid[]; i int; eid uuid; wsum numeric; acc numeric;
begin
  if cid is null or not public.is_admin(cid) or not public.user_has_connection(cid, conn_id, auth.uid()) then
    raise exception 'Solo la administración registra transferencias en esta conexión' using errcode = '42501';
  end if;
  if d is null then raise exception 'Indica la fecha de la transferencia' using errcode = 'P0001'; end if;
  if d > current_date then raise exception 'La fecha no puede ser futura' using errcode = 'P0001'; end if;
  if not public.cost_period_is_open(cid, d, conn_id) then
    raise exception 'El período % está cerrado en esta conexión', to_char(d, 'MM/YYYY') using errcode = 'P0001';
  end if;
  if b not in ('juveniles', 'libras') then raise exception 'Base de reparto no válida' using errcode = 'P0001'; end if;
  if jsonb_typeof(p->'lines') <> 'array' or jsonb_array_length(p->'lines') = 0 then
    raise exception 'Agrega al menos un destino' using errcode = 'P0001';
  end if;

  drop table if exists _trl;
  create temp table _trl on commit drop as
    select row_number() over () as line_no, l.origin_cycle_id, l.dest_cycle_id, l.juveniles, l.pounds
      from jsonb_to_recordset(p->'lines') as l(origin_cycle_id uuid, dest_cycle_id uuid, juveniles numeric, pounds numeric);

  for r in select * from _trl loop
    if r.origin_cycle_id is null or r.dest_cycle_id is null then
      raise exception 'Línea %: elige el pre-criadero y la piscina', r.line_no using errcode = 'P0001'; end if;
    if coalesce(r.juveniles, 0) <= 0 or r.juveniles <> trunc(r.juveniles) then
      raise exception 'Línea %: escribe los juveniles (número entero mayor que 0)', r.line_no using errcode = 'P0001'; end if;
    if r.pounds is not null and r.pounds < 0 then raise exception 'Línea %: las libras no pueden ser negativas', r.line_no using errcode = 'P0001'; end if;
    if b = 'libras' and coalesce(r.pounds, 0) <= 0 then
      raise exception 'Línea %: con reparto por libras, escribe las libras', r.line_no using errcode = 'P0001'; end if;
  end loop;
  if exists (select 1 from _trl group by origin_cycle_id, dest_cycle_id having count(*) > 1) then
    raise exception 'Un mismo pre-criadero y piscina aparecen dos veces' using errcode = 'P0001'; end if;

  for o in select distinct t.origin_cycle_id as id, y.company_id, y.closed_at, y.stocking_date, po.kind, po.name, po.farm_id
             from _trl t join public.cycles y on y.id = t.origin_cycle_id join public.ponds po on po.id = y.pond_id loop
    if o.company_id <> cid then raise exception 'La corrida de origen es de otra empresa' using errcode = '42501'; end if;
    if o.kind <> 'precriadero' then raise exception '% no es un pre-criadero', o.name using errcode = 'P0001'; end if;
    if o.closed_at is not null then raise exception 'El pre-criadero % ya está cerrado o transferido', o.name using errcode = 'P0001'; end if;
    if o.stocking_date is null or o.stocking_date > d then
      raise exception 'El pre-criadero % no está sembrado a esa fecha', o.name using errcode = 'P0001'; end if;
    if farm is null then farm := o.farm_id; elsif farm is distinct from o.farm_id then
      raise exception 'La transferencia es dentro de una misma camaronera' using errcode = 'P0001'; end if;
  end loop;
  if exists (select 1 from _trl where origin_cycle_id in (select dest_cycle_id from _trl)) then
    raise exception 'Un pre-criadero no puede ser origen y destino a la vez' using errcode = 'P0001'; end if;

  for x in select distinct t.dest_cycle_id as id, y.company_id, y.closed_at, y.start_date, y.stocking_date, y.stocking_origin, po.kind, po.name, po.farm_id
             from _trl t join public.cycles y on y.id = t.dest_cycle_id join public.ponds po on po.id = y.pond_id loop
    if x.company_id <> cid then raise exception 'La corrida destino es de otra empresa' using errcode = '42501'; end if;
    if x.kind <> 'piscina' then raise exception 'El destino % no es una piscina de engorde', x.name using errcode = 'P0001'; end if;
    if x.closed_at is not null then raise exception 'La corrida de la piscina % está cerrada', x.name using errcode = 'P0001'; end if;
    if x.start_date > d then raise exception 'La corrida de la piscina % empieza después de la transferencia', x.name using errcode = 'P0001'; end if;
    if x.stocking_date is not null and x.stocking_origin <> 'transferencia' then
      raise exception 'La piscina % ya se sembró con larva', x.name using errcode = 'P0001'; end if;
    if exists (select 1 from public.harvests h where h.cycle_id = x.id and h.connection_id = conn_id and h.voided_at is null) then
      raise exception 'La piscina % ya tiene cosecha', x.name using errcode = 'P0001'; end if;
    if x.farm_id is distinct from farm then raise exception 'La transferencia es dentro de una misma camaronera' using errcode = 'P0001'; end if;
  end loop;

  v_prefix := coalesce(public.connection_code(conn_id), '');
  doc := public.next_doc_number(cid, 'bio_transfers', conn_id);
  label := public.format_doc_label(v_prefix, 'TRB', doc);
  insert into public.bio_transfers(company_id, connection_id, doc_prefix, farm_id, doc_number, date, basis, notes)
    values (cid, conn_id, v_prefix, farm, doc, d, b, nullif(trim(p->>'notes'), '')) returning id into tid;
  insert into public.bio_transfer_lines(transfer_id, company_id, connection_id, line_no, origin_cycle_id, dest_cycle_id, juveniles, pounds)
    select tid, cid, conn_id, line_no, origin_cycle_id, dest_cycle_id, juveniles::int, pounds from _trl;

  eid := public.cost_juvenile_element(cid);
  for o in select distinct origin_cycle_id as id from _trl loop
    total := round(public.cycle_accumulated_cost(o.id, conn_id), 2);
    if total < 0 then
      raise exception 'El pre-criadero % tiene saldo negativo (USD %): revisa sus costos', public.cost_pond_label((select pond_id from public.cycles where id = o.id)), total
        using errcode = 'P0001'; end if;
    select array_agg(id order by line_no), array_agg(case when b = 'libras' then pounds else juveniles end order by line_no)
      into ids, w from public.bio_transfer_lines where transfer_id = tid and origin_cycle_id = o.id;
    amts := public.split_by_weight(total, w);
    select sum(v) into wsum from unnest(w) v; acc := 0;
    for i in 1..array_length(ids, 1) loop
      update public.bio_transfer_lines set cost = amts[i], base_cost = amts[i],
        share_pct = case when i = array_length(ids, 1) then 100 - acc else round(100 * w[i] / wsum, 6) end
       where id = ids[i];
      acc := acc + round(100 * w[i] / wsum, 6);
    end loop;
  end loop;

  for r in select l.*, po.pond_id as opond, pd.pond_id as dpond
             from public.bio_transfer_lines l join public.cycles po on po.id = l.origin_cycle_id join public.cycles pd on pd.id = l.dest_cycle_id
            where l.transfer_id = tid order by l.line_no loop
    if r.cost <> 0 then
      insert into public.cost_movements(company_id, connection_id, cost_center_id, cost_element_id, date, qty, unit, amount, source_type, source_id, document_ref, note)
        values (cid, conn_id, public.cost_stage(r.origin_cycle_id, '40'), eid, d, -r.juveniles / 1000.0, 'millar', -r.cost, 'transferencia', tid,
                label, 'Transferencia a ' || public.cost_pond_label(r.dpond)),
               (cid, conn_id, public.cost_stage(r.dest_cycle_id, '20'), eid, d, r.juveniles / 1000.0, 'millar', r.cost, 'transferencia', tid,
                label, 'Juveniles de ' || public.cost_pond_label(r.opond));
    end if;
  end loop;

  update public.cycles set closed_at = d where id in (select origin_cycle_id from _trl);
  update public.ponds set status = 'preparacion'
   where id in (select pond_id from public.cycles where id in (select origin_cycle_id from _trl)) and status = 'activa';
  perform public.bio_transfer_restock(dest_cycle_id) from (select distinct dest_cycle_id from _trl) z;

  perform public.accounting_build_transfer(tid);
  return jsonb_build_object('id', tid, 'doc_number', doc, 'doc_prefix', v_prefix, 'connection_id', conn_id);
end $$;

create or replace function public.bio_transfer_settle(tid uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare t public.bio_transfers; o record; bal numeric; amts numeric[]; ids uuid[]; dests uuid[]; shares numeric[]; i int; n int := 0; eid uuid; d date;
begin
  select * into t from public.bio_transfers where id = tid;
  if not found or t.status <> 'confirmada' then return 0; end if;
  eid := public.cost_juvenile_element(t.company_id);
  delete from public.cost_movements m using public.bio_transfer_lines l
   where l.transfer_id = tid and m.connection_id = t.connection_id and m.source_type = 'transferencia' and m.source_id = l.id
     and public.cost_period_is_open(m.company_id, m.period, m.connection_id);
  update public.bio_transfer_lines l set cost = l.base_cost + coalesce((
      select sum(m.amount) from public.cost_movements m
       where m.connection_id = t.connection_id and m.source_type = 'transferencia' and m.source_id = l.id and m.cost_center_id = public.cost_stage(l.dest_cycle_id, '20')), 0)
   where l.transfer_id = tid;
  d := case when public.cost_period_is_open(t.company_id, t.date, t.connection_id) then t.date else current_date end;
  for o in select distinct origin_cycle_id from public.bio_transfer_lines where transfer_id = tid loop
    bal := round(public.cycle_accumulated_cost(o.origin_cycle_id, t.connection_id), 2);
    if bal = 0 then continue; end if;
    select array_agg(id order by line_no), array_agg(dest_cycle_id order by line_no), array_agg(share_pct order by line_no)
      into ids, dests, shares from public.bio_transfer_lines where transfer_id = tid and origin_cycle_id = o.origin_cycle_id;
    amts := public.split_by_weight(bal, shares);
    for i in 1..array_length(ids, 1) loop
      continue when amts[i] = 0;
      insert into public.cost_movements(company_id, connection_id, cost_center_id, cost_element_id, date, amount, source_type, source_id, note)
        values (t.company_id, t.connection_id, public.cost_stage(o.origin_cycle_id, '40'), eid, d, -amts[i], 'transferencia', ids[i], 'Ajuste de transferencia (costo llegado después)'),
               (t.company_id, t.connection_id, public.cost_stage(dests[i], '20'), eid, d, amts[i], 'transferencia', ids[i], 'Ajuste de juveniles de ' || public.cost_pond_label((select pond_id from public.cycles where id = o.origin_cycle_id)));
      update public.bio_transfer_lines set cost = cost + amts[i] where id = ids[i];
      n := n + 1;
    end loop;
  end loop;
  perform public.accounting_build_transfer(tid);
  return n;
end $$;

create or replace function public.bio_transfer_void(tid uuid, reason text default null)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare t public.bio_transfers; x record;
begin
  select * into t from public.bio_transfers where id = tid;
  if not found then raise exception 'No se encontró la transferencia'; end if;
  if not public.is_admin(t.company_id) or not public.user_has_connection(t.company_id, t.connection_id, auth.uid()) then
    raise exception 'Solo la administración anula transferencias' using errcode = '42501';
  end if;
  if t.status = 'anulada' then return; end if;
  if exists (select 1 from public.accounting_entries where company_id = t.company_id and connection_id = t.connection_id and source = 'transferencia' and source_id = tid and exported_at is not null) then
    raise exception 'El diario de esta transferencia ya se exportó al ERP: no se puede anular' using errcode = 'P0001'; end if;
  for x in select distinct y.id, y.closed_at, po.name from public.bio_transfer_lines l join public.cycles y on y.id = l.dest_cycle_id
             join public.ponds po on po.id = y.pond_id where l.transfer_id = tid loop
    if x.closed_at is not null then raise exception 'La piscina % ya cerró su corrida: no se puede anular', x.name using errcode = 'P0001'; end if;
    if exists (select 1 from public.harvests where cycle_id = x.id and connection_id = t.connection_id and voided_at is null) then
      raise exception 'La piscina % ya tiene cosecha: no se puede anular', x.name using errcode = 'P0001'; end if;
  end loop;
  for x in select distinct y.id, y.pond_id, po.name from public.bio_transfer_lines l join public.cycles y on y.id = l.origin_cycle_id
             join public.ponds po on po.id = y.pond_id where l.transfer_id = tid loop
    if exists (select 1 from public.cycles where pond_id = x.pond_id and closed_at is null and id <> x.id) then
      raise exception 'El pre-criadero % ya empezó otra corrida: no se puede anular', x.name using errcode = 'P0001'; end if;
  end loop;

  delete from public.cost_movements where connection_id = t.connection_id and source_type = 'transferencia'
     and (source_id = tid or source_id in (select id from public.bio_transfer_lines where transfer_id = tid));
  update public.bio_transfers set status = 'anulada', voided_at = now(), voided_by = auth.uid(), void_reason = nullif(trim(reason), '') where id = tid;
  update public.cycles set closed_at = null where id in (select origin_cycle_id from public.bio_transfer_lines where transfer_id = tid);
  update public.ponds set status = 'activa'
   where id in (select y.pond_id from public.cycles y where y.id in (select origin_cycle_id from public.bio_transfer_lines where transfer_id = tid));
  for x in select distinct l.dest_cycle_id as id, po.name from public.bio_transfer_lines l join public.cycles y on y.id = l.dest_cycle_id
             join public.ponds po on po.id = y.pond_id where l.transfer_id = tid loop
    if not exists (select 1 from public.bio_transfer_lines l2 join public.bio_transfers t2 on t2.id = l2.transfer_id
                    where l2.dest_cycle_id = x.id and t2.status = 'confirmada')
       and (exists (select 1 from public.samplings where cycle_id = x.id and voided_at is null)
         or exists (select 1 from public.feed_issue_lines fl join public.feed_issues fi on fi.id = fl.issue_id
                     where fl.cycle_id = x.id and fl.kind = 'alimento' and fi.status <> 'anulado')) then
      raise exception 'La piscina % ya tiene alimento o muestreos con estos juveniles: anula esos registros primero', x.name using errcode = 'P0001';
    end if;
    perform public.bio_transfer_restock(x.id);
  end loop;
  perform public.accounting_build_transfer(tid);
end $$;

create or replace function public.corrida_mortalidad(cyid uuid, p jsonb)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  cy public.cycles;
  conn_id uuid;
  v_prefix text;
  d date := coalesce(nullif(p->>'date', '')::date, current_date);
  n bigint := nullif(p->>'animals', '')::bigint;
  why text := nullif(trim(p->>'reason'), '');
  pop bigint; pct numeric; aid uuid; doc int; r record; amt numeric; tot numeric := 0;
begin
  select * into cy from public.cycles where id = cyid;
  if not found then raise exception 'No se encontró la corrida' using errcode = 'P0001'; end if;
  conn_id := coalesce(nullif(p->>'connection_id', '')::uuid, public.default_connection_id(cy.company_id));
  if not public.is_admin(cy.company_id) or not public.user_has_connection(cy.company_id, conn_id, auth.uid()) then
    raise exception 'Solo la administración registra mortalidad anormal en esta conexión' using errcode = '42501';
  end if;
  if cy.stocking_date is null then raise exception 'La corrida aún no tiene siembra' using errcode = 'P0001'; end if;
  if cy.closed_at is not null then raise exception 'La corrida está cerrada' using errcode = 'P0001'; end if;
  if d > current_date + 1 then raise exception 'La fecha no puede ser futura' using errcode = 'P0001'; end if;
  if d < cy.stocking_date then raise exception 'La fecha es anterior a la siembra' using errcode = 'P0001'; end if;
  if why is null then raise exception 'Escribe el motivo (enfermedad, fuga, cosecha de emergencia…)' using errcode = 'P0001'; end if;
  if n is null or n <= 0 then raise exception 'Escribe los animales perdidos' using errcode = 'P0001'; end if;
  if exists (select 1 from public.harvests where cycle_id = cyid and connection_id = conn_id and voided_at is null and not legacy and harvest_type = 'final' and date <= d) then
    raise exception 'La corrida ya tiene cosecha final en esa fecha' using errcode = 'P0001';
  end if;
  pop := coalesce(public.corrida_poblacion(cyid, d, null),
                  cy.larvae_stocked - coalesce((select sum(round(pounds * 453.59237 / avg_weight_g))::bigint from public.harvests
                                                 where cycle_id = cyid and voided_at is null and date <= d and avg_weight_g > 0), 0));
  if pop is null or pop <= 0 then raise exception 'No se sabe la población de la piscina: registra un muestreo de población' using errcode = 'P0001'; end if;
  if n >= pop then raise exception 'Los animales perdidos (%) igualan o pasan la población estimada (%)', n, pop using errcode = 'P0001'; end if;
  pct := n::numeric / pop;
  v_prefix := coalesce(public.connection_code(conn_id), '');
  doc := public.next_doc_number(cy.company_id, 'corrida_ajustes:mortalidad', conn_id);
  insert into public.corrida_ajustes(company_id, connection_id, doc_prefix, cycle_id, kind, doc_number, date, animals, population, pct, reason)
    values (cy.company_id, conn_id, v_prefix, cyid, 'mortalidad', doc, d, n, pop, round(pct, 6), why)
    returning id into aid;
  for r in select * from public.corrida_saldos(cyid, d, null, aid, conn_id) loop
    continue when r.stage = '40';
    amt := round(r.saldo * pct, 2);
    continue when amt = 0;
    insert into public.corrida_ajuste_lineas(company_id, connection_id, ajuste_id, stage, center_id, amount)
      values (cy.company_id, conn_id, aid, r.stage, public.cost_stage(cyid, r.stage), amt);
    tot := tot + amt;
  end loop;
  update public.corrida_ajustes set amount = tot where id = aid;
  perform public.accounting_build_ajuste(aid);
  perform public.corrida_revalorar(cyid, conn_id);
  return aid;
end $$;

drop function if exists public.corrida_cierre(uuid);
create or replace function public.corrida_cierre(cyid uuid, p_connection uuid default null)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  cy public.cycles;
  conn record;
  aid uuid;
  r record;
  tot numeric;
  amt numeric;
  v_prefix text;
  doc int;
begin
  select * into cy from public.cycles where id = cyid;
  if not found then return; end if;

  for conn in
    select c.id as connection_id
      from public.db_connections c
     where c.company_id = cy.company_id
       and (p_connection is null or c.id = p_connection)
     order by c.is_default desc, c.created_at
  loop
    select id into aid
      from public.corrida_ajustes
     where cycle_id = cyid and connection_id = conn.connection_id and kind = 'cierre' and status = 'activo';

    if aid is not null and exists (select 1 from public.accounting_entries where source = 'ajuste_corrida' and source_id = aid and exported_at is not null) then
      continue;
    end if;

    if cy.closed_at is null then
      if aid is not null then
        update public.corrida_ajustes set status = 'anulado', voided_at = now(), void_reason = 'Corrida reabierta' where id = aid;
        perform public.accounting_build_ajuste(aid);
      end if;
      continue;
    end if;

    if exists (select 1 from public.harvests where cycle_id = cyid and connection_id = conn.connection_id and voided_at is null and legacy) then
      continue;
    end if;

    tot := 0;
    if aid is null then
      if not exists (select 1 from public.corrida_saldos(cyid, null, null, null, conn.connection_id) s where round(s.saldo, 2) <> 0) then
        continue;
      end if;
      v_prefix := coalesce(public.connection_code(conn.connection_id), '');
      doc := public.next_doc_number(cy.company_id, 'corrida_ajustes:cierre', conn.connection_id);
      insert into public.corrida_ajustes(company_id, connection_id, doc_prefix, cycle_id, kind, doc_number, date, reason)
        values (cy.company_id, conn.connection_id, v_prefix, cyid, 'cierre', doc, cy.closed_at, 'Cierre de la corrida')
        returning id into aid;
    else
      update public.corrida_ajustes set date = cy.closed_at where id = aid;
      delete from public.corrida_ajuste_lineas where ajuste_id = aid;
    end if;

    for r in select * from public.corrida_saldos(cyid, null, null, aid, conn.connection_id) loop
      amt := round(r.saldo, 2);
      continue when amt = 0;
      insert into public.corrida_ajuste_lineas(company_id, connection_id, ajuste_id, stage, center_id, amount)
        values (cy.company_id, conn.connection_id, aid, r.stage, public.cost_stage(cyid, r.stage), amt);
      tot := tot + amt;
    end loop;

    if tot = 0 and not exists (select 1 from public.corrida_ajuste_lineas where ajuste_id = aid) then
      delete from public.accounting_entries where source = 'ajuste_corrida' and source_id = aid and exported_at is null;
      delete from public.corrida_ajustes where id = aid;
      continue;
    end if;

    update public.corrida_ajustes set amount = tot where id = aid;
    perform public.accounting_build_ajuste(aid);
  end loop;
end $$;

drop function if exists public.corrida_revalorar(uuid);
create or replace function public.corrida_revalorar(cyid uuid, p_connection uuid default null)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare r record; n int := 0;
begin
  for r in
    select id from public.harvests
     where cycle_id = cyid and not legacy
       and (p_connection is null or connection_id = p_connection)
     order by date, created_at, id
  loop
    perform public.harvest_value(r.id);
    perform public.accounting_build_harvest(r.id);
    n := n + 1;
  end loop;
  perform public.corrida_cierre(cyid, p_connection);
  return n;
end $$;

create or replace function public.corrida_ajuste_anular(aid uuid, reason text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare t public.corrida_ajustes;
begin
  select * into t from public.corrida_ajustes where id = aid;
  if not found then raise exception 'No se encontró el ajuste' using errcode = 'P0001'; end if;
  if not public.is_admin(t.company_id) or not public.user_has_connection(t.company_id, t.connection_id, auth.uid()) then
    raise exception 'Solo la administración anula ajustes' using errcode = '42501';
  end if;
  if t.kind <> 'mortalidad' then raise exception 'El ajuste de cierre se anula reabriendo la corrida' using errcode = 'P0001'; end if;
  if t.status = 'anulado' then return; end if;
  if nullif(trim(reason), '') is null then raise exception 'Escribe el motivo de la anulación' using errcode = 'P0001'; end if;
  if exists (select 1 from public.accounting_entries where source = 'ajuste_corrida' and source_id = aid and exported_at is not null) then
    raise exception 'El diario de este ajuste ya se exportó' using errcode = 'P0001';
  end if;
  update public.corrida_ajustes set status = 'anulado', voided_at = now(), void_reason = trim(reason) where id = aid;
  perform public.accounting_build_ajuste(aid);
  perform public.corrida_revalorar(t.cycle_id, t.connection_id);
end $$;

create or replace function public.erp_cost_reprorate(pid uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare t public.prorrateos; f record; amts numeric[]; ids uuid[]; i int; el uuid;
begin
  select * into t from public.prorrateos where id = pid;
  if not found or t.status <> 'aplicado' then return; end if;
  el := (select id from public.cost_elements where company_id = t.company_id and code = 'INSUM');
  for f in select s.id, s.issue_line_id, l.subtotal from public.prorrateo_fuentes s join public.feed_issue_lines l on l.id = s.issue_line_id
            where s.prorrateo_id = pid and s.active and s.amount is distinct from l.subtotal loop
    update public.prorrateo_fuentes set amount = f.subtotal where id = f.id;
    select array_agg(id order by coalesce(cycle_id, center_id)), array_agg(weight order by coalesce(cycle_id, center_id)) into ids, amts
      from public.prorrateo_lineas where prorrateo_id = pid and issue_line_id = f.issue_line_id;
    amts := public.split_by_weight(f.subtotal, amts);
    for i in 1..coalesce(array_length(ids, 1), 0) loop
      update public.prorrateo_lineas set amount = amts[i] where id = ids[i];
    end loop;
  end loop;
  delete from public.cost_movements where company_id = t.company_id and connection_id = t.connection_id and source_type = 'prorrateo' and source_id = pid;
  insert into public.cost_movements(company_id, connection_id, cost_center_id, cost_element_id, date, amount, source_type, source_id, note)
  select t.company_id, t.connection_id, coalesce(l.center_id, public.cost_stage(l.cycle_id, t.stage)), el, t.date, l.amount, 'prorrateo', pid, 'Prorrateo de ' || i2.item_name
    from public.prorrateo_lineas l join public.feed_issue_lines i2 on i2.id = l.issue_line_id
   where l.prorrateo_id = pid and l.amount <> 0;
  update public.prorrateos set total = coalesce((select sum(amount) from public.prorrateo_fuentes where prorrateo_id = pid and active), 0) where id = pid;
  perform public.accounting_build_prorrateo(pid);
end $$;

create or replace function public.erp_inv_void_check(p_issue uuid, p_reason text)
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare h public.feed_issues; s public.erp_inventory_sync; r record;
begin
  select * into h from public.feed_issues where id = p_issue;
  if not found or not public.is_member(h.company_id) or not public.user_has_connection(h.company_id, h.connection_id, auth.uid()) then
    raise exception 'No se encontró el descargo';
  end if;
  if not public.is_admin(h.company_id) then raise exception 'Solo la administración puede anular un descargo que ya está en el ERP' using errcode = '42501'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Escribe el motivo de la anulación'; end if;
  select * into s from public.erp_inventory_sync where issue_id = p_issue and status in ('enviado', 'existia');
  if not found then return null; end if;
  select p.doc_number, p.doc_prefix into r
    from public.prorrateo_fuentes f join public.prorrateos p on p.id = f.prorrateo_id
    join public.feed_issue_lines l on l.id = f.issue_line_id
   where l.issue_id = p_issue and f.active limit 1;
  if found then
    raise exception 'Este descargo ya se prorrateó (%): anula primero el prorrateo en Costos › Prorrateo',
      public.format_doc_label(r.doc_prefix, 'PRO', r.doc_number);
  end if;
  if s.erp_num_comp is null then raise exception 'Falta el número de comprobante del ERP de este descargo'; end if;
  return s.id;
end $$;

create or replace function public.erp_inv_harvest_void_check(p_harvest uuid, p_reason text)
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare h public.harvests; s public.erp_inventory_sync;
begin
  select * into h from public.harvests where id = p_harvest;
  if not found or not public.is_member(h.company_id) or not public.user_has_connection(h.company_id, h.connection_id, auth.uid()) then
    raise exception 'No se encontró la cosecha';
  end if;
  select * into s from public.erp_inventory_sync where harvest_id = p_harvest and status in ('enviado', 'existia') and erp_voided_at is null;
  if not found then return null; end if;
  if not public.is_admin(h.company_id) then raise exception 'Solo la administración puede anular una cosecha que ya está en el ERP' using errcode = '42501'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Escribe el motivo de la anulación'; end if;
  if s.erp_num_comp is null then raise exception 'Falta el número de comprobante del ERP de esta cosecha'; end if;
  return s.id;
end $$;

-- Contexto de clave API externa ERP (empresa + conexión)
create or replace function public.erp_key_context(key_hash text)
returns table(company_id uuid, connection_id uuid)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare cid uuid; conn uuid;
begin
  update public.erp_api_keys k set last_used_at = now()
   where k.key_hash = erp_key_context.key_hash and k.revoked_at is null
  returning k.company_id, k.connection_id into cid, conn;
  if cid is null then raise exception 'Clave de servicio no válida' using errcode = '28000'; end if;
  return query select cid, conn;
end $$;

create or replace function public.erp_cycle_cost(key_hash text, p_cycle_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare ctx record; c record; total numeric; lb numeric; elems jsonb; stages jsonb;
begin
  select * into ctx from public.erp_key_context(key_hash);
  select cc.* into c from public.cost_centers cc where cc.cycle_id = p_cycle_id and cc.company_id = ctx.company_id;
  if c.id is null then raise exception 'Corrida no encontrada' using errcode = 'P0002'; end if;
  create temp table if not exists _cycle_movs (cost_element_id uuid, center_code text, amount numeric) on commit drop;
  truncate _cycle_movs;
  insert into _cycle_movs
    select m.cost_element_id, coalesce(s.erp_code, s.path), m.amount
      from public.cost_movements m
      join public.cost_centers s on s.id = m.cost_center_id
     where s.company_id = ctx.company_id and m.connection_id = ctx.connection_id
       and (s.id = c.id or s.path like c.path || '.%');
  select coalesce(sum(amount), 0) into total from _cycle_movs;
  select coalesce(sum(pounds), 0) into lb from public.harvests h
   where h.cycle_id = p_cycle_id and h.connection_id = ctx.connection_id and h.voided_at is null;
  select coalesce(jsonb_agg(jsonb_build_object('code', e.code, 'name', e.name, 'amount', s.amt) order by e.sort_order), '[]'::jsonb)
    into elems from (select cost_element_id, sum(amount) amt from _cycle_movs group by 1) s
    join public.cost_elements e on e.id = s.cost_element_id;
  select coalesce(jsonb_agg(jsonb_build_object('cost_center_code', center_code, 'amount', amt) order by center_code), '[]'::jsonb)
    into stages from (select center_code, sum(amount) amt from _cycle_movs group by 1) s;
  return jsonb_build_object('cycle_id', p_cycle_id, 'connection_id', ctx.connection_id,
    'cost_center_code', coalesce(c.erp_code, c.path),
    'total_cost', total, 'harvested_lb', lb, 'cost_per_lb', case when lb > 0 then round(total / lb, 4) end,
    'elements', elems, 'stages', stages);
end $$;

create or replace function public.erp_list_batches(key_hash text, p_status text default 'aprobado')
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare ctx record; out jsonb;
begin
  select * into ctx from public.erp_key_context(key_hash);
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', b.id, 'connection_id', b.connection_id, 'period', to_char(b.period, 'YYYY-MM'), 'kind', b.kind, 'status', b.status,
      'idempotency_key', b.idempotency_key, 'total_debit', b.total_debit, 'total_credit', b.total_credit,
      'erp_document_id', b.erp_document_id, 'created_at', b.created_at,
      'lines', (select coalesce(jsonb_agg(jsonb_build_object(
          'line_no', l.line_no, 'date', l.date, 'account_code', l.account_code,
          'cost_center_code', l.cost_center_code, 'debit', l.debit, 'credit', l.credit,
          'description', l.description) order by l.line_no), '[]'::jsonb)
        from public.journal_lines l where l.batch_id = b.id)
    ) order by b.period, b.created_at), '[]'::jsonb) into out
  from public.journal_batches b
  where b.company_id = ctx.company_id and b.connection_id = ctx.connection_id and (p_status is null or b.status = p_status);
  update public.journal_batches set sent_at = now()
    where company_id = ctx.company_id and connection_id = ctx.connection_id and status = 'aprobado' and (p_status is null or p_status = 'aprobado');
  return out;
end $$;

create or replace function public.erp_ack_batch(key_hash text, p_batch_id uuid, p_idempotency_key text, p_erp_document_id text, p_error text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare ctx record; b public.journal_batches;
begin
  select * into ctx from public.erp_key_context(key_hash);
  select * into b from public.journal_batches jb where jb.id = p_batch_id and jb.company_id = ctx.company_id;
  if b.id is null then raise exception 'Lote no encontrado' using errcode = 'P0002'; end if;
  if b.connection_id is distinct from ctx.connection_id then
    perform public.log_erp_firewall_violation(ctx.company_id, 'api_erp', 'erp_ack_batch', 'journal_batches', b.id, b.connection_id, ctx.connection_id, ctx.connection_id, 'Clave API de otra conexión intentó confirmar lote');
    raise exception 'Firewall ERP: esta clave API no pertenece a la conexión del lote' using errcode = '23514';
  end if;
  if b.idempotency_key <> p_idempotency_key then
    raise exception 'La clave de idempotencia no corresponde al lote' using errcode = 'P0001';
  end if;
  return public.cost_post_batch(b.id, nullif(trim(p_erp_document_id), ''), nullif(trim(p_error), ''));
end $$;

-- Historial preservando connection_id (NULL en samplings y water_readings)
create or replace function public.feed_issue_log(p_id uuid, p_action text, p_old jsonb, p_new jsonb)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  insert into public.record_history(company_id, connection_id, table_name, record_id, doc_number, action, old_data, new_data)
  select i.company_id, i.connection_id, 'feed_issues', i.id, i.doc_number, p_action, p_old, p_new
    from public.feed_issues i where i.id = p_id
$$;

create or replace function public.record_log()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare o jsonb := to_jsonb(old); n jsonb := to_jsonb(new); k text; od jsonb := '{}'; nd jsonb := '{}'; conn_id uuid;
begin
  for k in select jsonb_object_keys(n) loop
    if k in ('updated_at','updated_by','voided_by') then continue; end if;
    if o->k is distinct from n->k then od := od || jsonb_build_object(k, o->k); nd := nd || jsonb_build_object(k, n->k); end if;
  end loop;
  if nd = '{}'::jsonb then return null; end if;
  conn_id := nullif(n->>'connection_id', '')::uuid;
  insert into public.record_history(company_id, connection_id, table_name, record_id, doc_number, action, old_data, new_data)
  values (new.company_id, conn_id, tg_table_name, new.id, new.doc_number,
    case when new.voided_at is not null and old.voided_at is null then 'anular'
         when new.voided_at is null and old.voided_at is not null then 'reactivar' else 'editar' end,
    od, nd);
  return null;
end $$;

create or replace function public.registro_erp_activar(cid uuid, p_hash text, p_activo boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_admin(cid) then raise exception 'Solo un administrador puede cambiar esto' using errcode = '42501'; end if;
  if not p_activo then
    delete from public.signup_erp where company_id = cid;
    return;
  end if;
  if exists (select 1 from public.signup_erp where company_id <> cid) then
    raise exception 'Otra empresa ya recibe las cuentas nuevas';
  end if;
  if public.default_connection_id(cid) is null then
    raise exception 'Primero configura al menos una conexión ERP en Ajustes › ERP';
  end if;
  insert into public.signup_erp(company_id, token_hash) values (cid, p_hash)
  on conflict (id) do update set company_id = excluded.company_id, token_hash = excluded.token_hash, enabled_by = auth.uid(), enabled_at = now();
end $$;

create or replace function public.registro_erp_conexion(p_token text)
returns table(company_id uuid, mode text, host text, port integer, database_name text, username text, password_enc text, ssl_mode text, agent_url text, agent_key_enc text, cf_access_client_id text, cf_access_secret_enc text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select r.company_id, c.mode, c.host, c.port, c.database_name, c.username, c.password_enc, c.ssl_mode,
         c.agent_url, c.agent_key_enc, c.cf_access_client_id, c.cf_access_secret_enc
    from public.signup_erp r
    join public.db_connections c on c.id = public.default_connection_id(r.company_id)
   where r.token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex');
$$;

-- =====================================================================
-- 10. Permisos de ejecución explícitos (solo authenticated; nunca anon)
-- =====================================================================
do $$
declare fn text;
begin
  foreach fn in array array[
    'public.format_doc_label(text, text, integer)',
    'public.feed_issue_label(integer, text)',
    'public.harvest_label(integer, text)',
    'public.default_connection_id(uuid)',
    'public.connection_code(uuid)',
    'public.user_has_connection(uuid, uuid, uuid)',
    'public.next_doc_number(uuid, text, uuid)',
    'public.erp_cc_pending(uuid, uuid)',
    'public.erp_cc_result(uuid, jsonb, uuid)',
    'public.erp_cc_failed(uuid, text, uuid)',
    'public.product_account_for(uuid, text, text, uuid)',
    'public.import_product_accounts(uuid, jsonb, boolean, uuid)',
    'public.harvest_accounts(uuid, uuid)',
    'public.vr_accounts(uuid, uuid)',
    'public.cost_period_is_open(uuid, date, uuid)',
    'public.close_cost_period(uuid, date, uuid)',
    'public.reopen_cost_period(uuid, date, uuid)',
    'public.cost_sync_source(uuid, text, uuid, uuid, text, date, numeric, text, numeric, text, text, uuid)',
    'public.erp_inv_pending(uuid, uuid, uuid)',
    'public.erp_inv_result(uuid, uuid, jsonb, uuid)',
    'public.erp_inv_failed(uuid, uuid, text, uuid)',
    'public.erp_inv_voided(uuid, uuid, jsonb, uuid)',
    'public.erp_inv_cost_targets(uuid, uuid)',
    'public.erp_inv_cost_apply(uuid, jsonb, uuid)',
    'public.corrida_saldos(uuid, date, uuid, uuid, uuid)',
    'public.farm_cif_saldos(uuid, uuid, date, uuid, uuid)',
    'public.harvest_cif_pendiente(uuid, date, uuid)',
    'public.vr_candidatos(uuid, date, uuid)',
    'public.accounting_put_entry(uuid, text, uuid, date, text, text, jsonb, text, uuid)',
    'public.accounting_write_entry(uuid, text, uuid, date, text, text, text, jsonb, uuid)',
    'public.accounting_rebuild(uuid, date, date, text[], uuid)',
    'public.erp_journal_next_part(uuid, text, text, uuid)',
    'public.erp_journal_record(uuid, text, text, integer, text, text, text, text, numeric, integer, text, uuid[], jsonb, uuid)',
    'public.erp_journal_set_info(uuid, text, jsonb, uuid)',
    'public.erp_journal_void(uuid, uuid, text, uuid)',
    'public.cost_center_sums(uuid, date, uuid)',
    'public.cost_element_sums(uuid, text, date, uuid)',
    'public.cycle_accumulated_cost(uuid, uuid)',
    'public.cycles_indirect_cost(uuid[], uuid)',
    'public.cycles_ledger_cost(uuid[], uuid)',
    'public.cuadre_libro(uuid, date, uuid)',
    'public.cuadre_fuera_corridas(uuid, uuid)',
    'public.cuadre_corridas(uuid[], uuid)',
    'public.centro_cuentas(uuid, text, uuid)',
    'public.corrida_cuentas_etapa(uuid, text, uuid)',
    'public.corrida_reparto(uuid, text, numeric, text, text, uuid)',
    'public.corrida_cierre(uuid, uuid)',
    'public.corrida_revalorar(uuid, uuid)'
  ] loop
    execute 'revoke all on function ' || fn || ' from public, anon';
    execute 'grant execute on function ' || fn || ' to authenticated';
  end loop;
end $$;

insert into public.schema_migrations (version, name)
values ('0072', 'segregacion_rpcs_y_firewall')
on conflict (version) do nothing;

notify pgrst, 'reload schema';
