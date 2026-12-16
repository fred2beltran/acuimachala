-- 0071_segregacion_conexiones_esquema.sql
-- Fase 1 (parte 1): Esquema de segregación total por conexión ERP (AZ / PL) dentro de una misma empresa.
--
-- Principios:
--   1. Estructura biológica/operativa única compartida (sin connection_id):
--      farms, ponds, cycles (cabecera biológica), cost_centers, cost_center_levels,
--      cost_categories, cost_elements, cost_phases, samplings, water_readings.
--   2. Aislamiento estricto por connection_id en todo lo relacionado con inventario,
--      costos, contabilidad, configuraciones ERP y sincronización hacia cada BD ERP.
--   3. Backfill 100 % idempotente: todos los históricos existentes se etiquetan en la
--      conexión por defecto actual (AZ · acuimachala_08_12_2026) conservando su referencia
--      histórica exacta (doc_prefix = '').
--   4. Configuración ERP centralizada por conexión (erp_connection_settings) + clonación
--      inicial idéntica desde AZ hacia PL (y warehouses, product_accounts, feed_items).
--   5. Permisos por usuario (memberships.default_connection_id + member_connections) y
--      bitácora de seguridad del Firewall Lógico ERP (erp_security_audit).

-- =====================================================================
-- 1. Metadatos de conexión en db_connections y permisos por usuario
-- =====================================================================
alter table public.db_connections
  add column if not exists code text,
  add column if not exists is_default boolean not null default false;

-- Marcar la conexión actualmente apuntada por inventory_settings (o la más antigua) como conexión por defecto (Conexión A).
update public.db_connections c
   set is_default = true
  from (
    select distinct on (dc.company_id) dc.id
      from public.db_connections dc
      left join public.inventory_settings s
        on s.company_id = dc.company_id and s.connection_id = dc.id
     where not exists (
       select 1 from public.db_connections d2
        where d2.company_id = dc.company_id and d2.is_default
     )
     order by dc.company_id, (s.connection_id is not null) desc, dc.created_at asc, dc.id asc
  ) pick
 where c.id = pick.id;

-- Asignar prefijos oficiales AZ (Conexión A · principal) y PL (Conexión B · plomo) cuando code está vacío.
with ranked as (
  select id, company_id, is_default, name, database_name,
         row_number() over (partition by company_id order by is_default desc, created_at asc, id asc) as rn
    from public.db_connections
)
update public.db_connections c
   set code = case
     when r.is_default or r.rn = 1 then 'AZ'
     when r.rn = 2 or lower(coalesce(r.database_name, '')) like '%plomo%' then 'PL'
     else upper(left(coalesce(nullif(regexp_replace(btrim(r.name), '[^A-Za-z0-9]+', '', 'g'), ''), 'C' || r.rn::text), 12))
   end
  from ranked r
 where c.id = r.id
   and (c.code is null or btrim(c.code) = '');

create unique index if not exists db_connections_default_uniq
  on public.db_connections (company_id)
  where is_default;

create unique index if not exists db_connections_company_code_uniq
  on public.db_connections (company_id, upper(code))
  where code is not null and btrim(code) <> '';

-- Conexión por defecto por usuario en memberships (flujo de ingreso obligatorio).
alter table public.memberships
  add column if not exists default_connection_id uuid references public.db_connections(id) on delete set null;

create index if not exists memberships_default_connection_idx
  on public.memberships (default_connection_id)
  where default_connection_id is not null;

-- Tabla de conexiones autorizadas por usuario (permisos por conexión en Equipo).
create table if not exists public.member_connections (
  company_id    uuid not null references public.companies(id) on delete cascade,
  user_id       uuid not null references auth.users(id) on delete cascade,
  connection_id uuid not null references public.db_connections(id) on delete cascade,
  created_at    timestamptz not null default now(),
  primary key (company_id, user_id, connection_id)
);

create index if not exists member_connections_user_idx
  on public.member_connections (user_id, company_id);
create index if not exists member_connections_conn_idx
  on public.member_connections (connection_id);

alter table public.member_connections enable row level security;

drop policy if exists member_connections_select on public.member_connections;
create policy member_connections_select on public.member_connections
  for select to authenticated
  using (public.is_admin(company_id) or user_id = (select auth.uid()));

drop policy if exists member_connections_write on public.member_connections;
create policy member_connections_write on public.member_connections
  for all to authenticated
  using (public.is_admin(company_id))
  with check (public.is_admin(company_id));

grant select, insert, update, delete on public.member_connections to authenticated;

-- Funciones base de resolución y permisos de conexión.
create or replace function public.default_connection_id(p_company uuid)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select c.id
    from public.db_connections c
    left join public.inventory_settings s
      on s.company_id = c.company_id and s.connection_id = c.id
   where c.company_id = p_company
   order by c.is_default desc, (s.connection_id is not null) desc, c.created_at asc, c.id asc
   limit 1
$$;

create or replace function public.connection_code(p_connection uuid)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select upper(coalesce(
    nullif(btrim(c.code), ''),
    nullif(regexp_replace(btrim(c.name), '[^A-Za-z0-9]+', '', 'g'), ''),
    'ERP'
  ))
    from public.db_connections c
   where c.id = p_connection
$$;

create or replace function public.user_has_connection(
  p_company uuid,
  p_connection uuid,
  p_user uuid default auth.uid()
)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    p_connection is not null
    and exists (
      select 1 from public.db_connections c
       where c.id = p_connection and c.company_id = p_company
    )
    and (
      exists (
        select 1 from public.member_connections mc
         where mc.company_id = p_company
           and mc.user_id = p_user
           and mc.connection_id = p_connection
      )
      or (
        -- Si aún no se configuró restricción explícita en member_connections para ese usuario,
        -- la administración accede a todas las conexiones de su empresa y campo a la suya por defecto.
        not exists (
          select 1 from public.member_connections mc2
           where mc2.company_id = p_company and mc2.user_id = p_user
        )
        and exists (
          select 1 from public.memberships m
           where m.company_id = p_company and m.user_id = p_user
             and (
               m.role = 'admin'
               or p_connection = coalesce(m.default_connection_id, public.default_connection_id(p_company))
             )
        )
      )
    )
$$;

-- Backfill de permisos y conexión por defecto para todos los usuarios existentes.
update public.memberships m
   set default_connection_id = public.default_connection_id(m.company_id)
 where m.default_connection_id is null
   and public.default_connection_id(m.company_id) is not null;

-- Admins reciben acceso inicial a todas las conexiones existentes; campo a su conexión por defecto (AZ).
insert into public.member_connections (company_id, user_id, connection_id)
select m.company_id, m.user_id, c.id
  from public.memberships m
  join public.db_connections c on c.company_id = m.company_id
 where m.role = 'admin'
    or c.id = coalesce(m.default_connection_id, public.default_connection_id(m.company_id))
on conflict do nothing;

-- =====================================================================
-- 2. Tabla centralizada de configuraciones ERP por conexión
--    (erp_connection_settings) + clonación inicial AZ -> PL
-- =====================================================================
create table if not exists public.erp_connection_settings (
  company_id              uuid not null references public.companies(id) on delete cascade,
  connection_id           uuid not null references public.db_connections(id) on delete cascade,
  erp_company             text not null default '1',
  erp_branch              text not null default '1',
  confirm_limit_usd       numeric,
  harvest_item_code       text,
  harvest_item_code_cola  text,
  harvest_warehouse_code  text not null default '4',
  transfer_debit_account  text,
  transfer_debit_name     text,
  transfer_credit_account text,
  transfer_credit_name    text,
  prorrateo_account       text,
  prorrateo_account_name  text,
  harvest_entero_account  text,
  harvest_entero_name     text,
  harvest_cola_account    text,
  harvest_cola_name       text,
  animals_account         text,
  animals_name            text,
  mortality_account       text,
  mortality_name          text,
  close_account           text,
  close_name              text,
  vr_asset_account        text,
  vr_asset_name           text,
  vr_gain_account         text,
  vr_gain_name            text,
  vr_loss_account         text,
  vr_loss_name            text,
  vr_tax_rate             numeric not null default 25,
  vr_min_weight_g         numeric not null default 5,
  erp_cc_mode             text not null default 'vista_previa',
  erp_inv_mode            text not null default 'vista_previa',
  erp_inv_tran            text not null default 'C001',
  erp_ing_mode            text not null default 'vista_previa',
  erp_ing_tran            text not null default '005',
  erp_asto_mode           text not null default 'vista_previa',
  erp_asto_tidu           jsonb not null default '{"cosecha":"009","siembra":"010","descargo":"010","prorrateo":"051","transferencia":"051","ajuste_corrida":"051","valor_razonable":"051"}'::jsonb,
  erp_asto_estado         text not null default 'MY',
  erp_asto_integracion    jsonb not null default '{"cosecha":"linea","siembra":"lote","descargo":"lote","prorrateo":"linea","transferencia":"linea","ajuste_corrida":"linea","valor_razonable":"linea"}'::jsonb,
  erp_cost_checked_at     timestamptz,
  updated_at              timestamptz not null default now(),
  updated_by              uuid references auth.users(id),
  primary key (company_id, connection_id)
);

create index if not exists erp_connection_settings_conn_idx
  on public.erp_connection_settings (connection_id);

alter table public.erp_connection_settings enable row level security;

drop policy if exists erp_connection_settings_select on public.erp_connection_settings;
create policy erp_connection_settings_select on public.erp_connection_settings
  for select to authenticated
  using (public.is_member(company_id));

drop policy if exists erp_connection_settings_write on public.erp_connection_settings;
create policy erp_connection_settings_write on public.erp_connection_settings
  for all to authenticated
  using (public.is_admin(company_id))
  with check (public.is_admin(company_id));

grant select, insert, update, delete on public.erp_connection_settings to authenticated;

-- Copiar la configuración vigente de inventory_settings a TODAS las conexiones de la empresa (AZ y copia idéntica a PL).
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
  erp_asto_mode, erp_asto_tidu, erp_asto_estado, erp_asto_integracion,
  erp_cost_checked_at, updated_at, updated_by
)
select
  c.company_id, c.id,
  coalesce(s.erp_company, '1'), coalesce(s.erp_branch, '1'), s.confirm_limit_usd,
  s.harvest_item_code, s.harvest_item_code_cola, coalesce(s.harvest_warehouse_code, '4'),
  s.transfer_debit_account, s.transfer_debit_name, s.transfer_credit_account, s.transfer_credit_name,
  s.prorrateo_account, s.prorrateo_account_name,
  s.harvest_entero_account, s.harvest_entero_name, s.harvest_cola_account, s.harvest_cola_name,
  s.animals_account, s.animals_name, s.mortality_account, s.mortality_name, s.close_account, s.close_name,
  s.vr_asset_account, s.vr_asset_name, s.vr_gain_account, s.vr_gain_name, s.vr_loss_account, s.vr_loss_name,
  coalesce(s.vr_tax_rate, 25), coalesce(s.vr_min_weight_g, 5),
  coalesce(s.erp_cc_mode, 'vista_previa'), coalesce(s.erp_inv_mode, 'vista_previa'), coalesce(s.erp_inv_tran, 'C001'),
  coalesce(s.erp_ing_mode, 'vista_previa'), coalesce(s.erp_ing_tran, '005'),
  coalesce(s.erp_asto_mode, 'vista_previa'),
  coalesce(s.erp_asto_tidu, '{"cosecha":"009","siembra":"010","descargo":"010","prorrateo":"051","transferencia":"051","ajuste_corrida":"051","valor_razonable":"051"}'::jsonb),
  coalesce(s.erp_asto_estado, 'MY'),
  coalesce(s.erp_asto_integracion, '{"cosecha":"linea","siembra":"lote","descargo":"lote","prorrateo":"linea","transferencia":"linea","ajuste_corrida":"linea","valor_razonable":"linea"}'::jsonb),
  case when c.is_default then s.erp_cost_checked_at else null end,
  coalesce(s.updated_at, now()), s.updated_by
from public.db_connections c
left join public.inventory_settings s on s.company_id = c.company_id
on conflict (company_id, connection_id) do nothing;

-- =====================================================================
-- 3. Bitácora de auditoría del Firewall Lógico ERP (erp_security_audit)
-- =====================================================================
create table if not exists public.erp_security_audit (
  id                   uuid primary key default gen_random_uuid(),
  company_id           uuid not null references public.companies(id) on delete cascade,
  user_id              uuid default auth.uid(),
  module               text not null,
  action               text not null,
  entity_type          text not null,
  entity_id            uuid,
  record_connection_id uuid references public.db_connections(id) on delete set null,
  target_connection_id uuid references public.db_connections(id) on delete set null,
  active_connection_id uuid references public.db_connections(id) on delete set null,
  reason               text not null,
  details              jsonb,
  created_at           timestamptz not null default now()
);

create index if not exists erp_security_audit_company_created_idx
  on public.erp_security_audit (company_id, created_at desc);

alter table public.erp_security_audit enable row level security;

drop policy if exists erp_security_audit_select on public.erp_security_audit;
create policy erp_security_audit_select on public.erp_security_audit
  for select to authenticated
  using (public.is_admin(company_id));

grant select on public.erp_security_audit to authenticated;

create or replace function public.log_erp_firewall_violation(
  p_company uuid,
  p_module text,
  p_action text,
  p_entity_type text,
  p_entity_id uuid,
  p_record_conn uuid,
  p_target_conn uuid,
  p_active_conn uuid,
  p_reason text,
  p_details jsonb default null
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare aid uuid;
begin
  if not public.is_member(p_company) then
    raise exception 'Sin acceso a la empresa' using errcode = '42501';
  end if;
  insert into public.erp_security_audit (
    company_id, user_id, module, action, entity_type, entity_id,
    record_connection_id, target_connection_id, active_connection_id, reason, details
  ) values (
    p_company, auth.uid(), left(coalesce(p_module, 'erp'), 80), left(coalesce(p_action, 'sync'), 80),
    left(coalesce(p_entity_type, 'record'), 80), p_entity_id,
    p_record_conn, p_target_conn, p_active_conn, left(coalesce(p_reason, 'Cruce de conexión bloqueado'), 500), p_details
  ) returning id into aid;
  return aid;
end $$;

grant execute on function public.log_erp_firewall_violation(uuid, text, text, text, uuid, uuid, uuid, uuid, text, jsonb) to authenticated;

-- =====================================================================
-- 4. Agregar connection_id y doc_prefix + backfill 100 % a Conexión A (AZ)
-- =====================================================================

-- 4.1 Catálogos ERP por conexión
alter table public.warehouses       add column if not exists connection_id uuid references public.db_connections(id);
alter table public.product_accounts add column if not exists connection_id uuid references public.db_connections(id);
alter table public.feed_items       add column if not exists connection_id uuid references public.db_connections(id);
alter table public.erp_accounts     add column if not exists connection_id uuid references public.db_connections(id);
alter table public.account_mappings add column if not exists connection_id uuid references public.db_connections(id);
alter table public.erp_api_keys     add column if not exists connection_id uuid references public.db_connections(id);

update public.warehouses       set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.product_accounts set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.feed_items       set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.erp_accounts     set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.account_mappings set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.erp_api_keys     set connection_id = public.default_connection_id(company_id) where connection_id is null;

-- Actualizar constraints/índices únicos de catálogos ERP para incluir connection_id.
alter table public.warehouses drop constraint if exists warehouses_company_id_erp_code_key;
drop index if exists public.warehouses_company_id_erp_code_key;
create unique index if not exists warehouses_company_conn_erp_code_uniq
  on public.warehouses (company_id, connection_id, erp_code);

drop index if exists public.product_accounts_key;
create unique index if not exists product_accounts_conn_key
  on public.product_accounts (company_id, connection_id, product_code, movement);

alter table public.feed_items drop constraint if exists feed_items_pkey;
drop index if exists public.feed_items_barcode;
alter table public.feed_items alter column connection_id set not null;
alter table public.feed_items add primary key (company_id, connection_id, erp_code);
create unique index if not exists feed_items_conn_barcode
  on public.feed_items (company_id, connection_id, barcode)
  where barcode is not null;

alter table public.erp_accounts drop constraint if exists erp_accounts_pkey;
alter table public.erp_accounts alter column connection_id set not null;
alter table public.erp_accounts add primary key (company_id, connection_id, code);

drop index if exists public.account_mappings_key;
create unique index if not exists account_mappings_conn_key
  on public.account_mappings (company_id, connection_id, cost_element_id, coalesce(center_kind, '*'));

-- Clonar bodegas, cuentas por producto y feed_items de Conexión A (default) a Conexión B (y otras conexiones sin filas aún).
insert into public.warehouses (company_id, connection_id, farm_id, erp_code, name, active)
select w.company_id, target.id, w.farm_id, w.erp_code, w.name, w.active
  from public.warehouses w
  join public.db_connections target
    on target.company_id = w.company_id and target.id <> w.connection_id
 where w.connection_id = public.default_connection_id(w.company_id)
   and not exists (
     select 1 from public.warehouses w2
      where w2.company_id = target.company_id
        and w2.connection_id = target.id
        and w2.erp_code = w.erp_code
   );

insert into public.product_accounts (
  company_id, connection_id, product_code, product_name, movement,
  debit_account, debit_name, credit_account, credit_name, prorratea, updated_by
)
select a.company_id, target.id, a.product_code, a.product_name, a.movement,
       a.debit_account, a.debit_name, a.credit_account, a.credit_name, a.prorratea, a.updated_by
  from public.product_accounts a
  join public.db_connections target
    on target.company_id = a.company_id and target.id <> a.connection_id
 where a.connection_id = public.default_connection_id(a.company_id)
   and not exists (
     select 1 from public.product_accounts a2
      where a2.company_id = target.company_id
        and a2.connection_id = target.id
        and a2.product_code = a.product_code
        and a2.movement = a.movement
   );

insert into public.feed_items (company_id, connection_id, erp_code, unit, kg_per_unit, unit_cost, min_stock, barcode)
select f.company_id, target.id, f.erp_code, f.unit, f.kg_per_unit, f.unit_cost, f.min_stock, f.barcode
  from public.feed_items f
  join public.db_connections target
    on target.company_id = f.company_id and target.id <> f.connection_id
 where f.connection_id = public.default_connection_id(f.company_id)
on conflict (company_id, connection_id, erp_code) do nothing;

-- 4.2 Tablas operativas de costo, inventario, contabilidad y sincronización ERP
alter table public.cycles                 add column if not exists larvae_connection_id uuid references public.db_connections(id);

alter table public.feed_issues            add column if not exists connection_id uuid references public.db_connections(id);
alter table public.feed_issues            add column if not exists doc_prefix text not null default '';
alter table public.feed_issue_lines       add column if not exists connection_id uuid references public.db_connections(id);
alter table public.stock_movements        add column if not exists connection_id uuid references public.db_connections(id);
alter table public.feedings               add column if not exists connection_id uuid references public.db_connections(id);
alter table public.feedings               add column if not exists doc_prefix text not null default '';
alter table public.harvests               add column if not exists connection_id uuid references public.db_connections(id);
alter table public.harvests               add column if not exists doc_prefix text not null default '';
alter table public.harvest_cost_lines     add column if not exists connection_id uuid references public.db_connections(id);
alter table public.bio_transfers          add column if not exists connection_id uuid references public.db_connections(id);
alter table public.bio_transfers          add column if not exists doc_prefix text not null default '';
alter table public.bio_transfer_lines     add column if not exists connection_id uuid references public.db_connections(id);
alter table public.corrida_ajustes        add column if not exists connection_id uuid references public.db_connections(id);
alter table public.corrida_ajustes        add column if not exists doc_prefix text not null default '';
alter table public.corrida_ajuste_lineas  add column if not exists connection_id uuid references public.db_connections(id);
alter table public.expenses               add column if not exists connection_id uuid references public.db_connections(id);
alter table public.expenses               add column if not exists doc_prefix text not null default '';
alter table public.cost_movements         add column if not exists connection_id uuid references public.db_connections(id);
alter table public.cost_periods           add column if not exists connection_id uuid references public.db_connections(id);
alter table public.prorrateos             add column if not exists connection_id uuid references public.db_connections(id);
alter table public.prorrateos             add column if not exists doc_prefix text not null default '';
alter table public.prorrateo_fuentes      add column if not exists connection_id uuid references public.db_connections(id);
alter table public.prorrateo_lineas       add column if not exists connection_id uuid references public.db_connections(id);
alter table public.valuaciones_nic41      add column if not exists connection_id uuid references public.db_connections(id);
alter table public.valuaciones_nic41      add column if not exists doc_prefix text not null default '';
alter table public.valuacion_nic41_lineas add column if not exists connection_id uuid references public.db_connections(id);
alter table public.accounting_entries     add column if not exists connection_id uuid references public.db_connections(id);
alter table public.accounting_entry_lines add column if not exists connection_id uuid references public.db_connections(id);
alter table public.journal_batches        add column if not exists connection_id uuid references public.db_connections(id);
alter table public.journal_lines          add column if not exists connection_id uuid references public.db_connections(id);
alter table public.record_history         add column if not exists connection_id uuid references public.db_connections(id);
alter table public.erp_inventory_sync     add column if not exists connection_id uuid references public.db_connections(id);
alter table public.erp_cost_changes       add column if not exists connection_id uuid references public.db_connections(id);
alter table public.erp_journals           add column if not exists connection_id uuid references public.db_connections(id);
alter table public.erp_cost_center_sync   add column if not exists connection_id uuid references public.db_connections(id);

-- Backfill 100 % de registros históricos hacia la Conexión A (por defecto de la empresa).
-- Desactivamos temporalmente solo los triggers de protección de edición para el backfill limpio de filas históricas.
update public.cycles
   set larvae_connection_id = public.default_connection_id(company_id)
 where larvae_connection_id is null
   and (larvae_item_code is not null or coalesce(larvae_cost, 0) > 0);

update public.feed_issues            set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.feed_issue_lines       set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.stock_movements        set connection_id = public.default_connection_id(company_id) where connection_id is null;

-- Para tablas con trigger record_control/feedings_issue_guard, usamos session flag acui.backfill para no alterar updated_at/updated_by.
alter table public.feedings disable trigger user;
update public.feedings set connection_id = public.default_connection_id(company_id) where connection_id is null;
alter table public.feedings enable trigger user;

alter table public.harvests disable trigger user;
update public.harvests set connection_id = public.default_connection_id(company_id) where connection_id is null;
alter table public.harvests enable trigger user;

alter table public.expenses disable trigger user;
update public.expenses set connection_id = public.default_connection_id(company_id) where connection_id is null;
alter table public.expenses enable trigger user;

alter table public.cost_movements disable trigger user;
update public.cost_movements set connection_id = public.default_connection_id(company_id) where connection_id is null;
alter table public.cost_movements enable trigger user;

update public.harvest_cost_lines     set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.bio_transfers          set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.bio_transfer_lines     set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.corrida_ajustes        set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.corrida_ajuste_lineas  set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.cost_periods           set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.prorrateos             set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.prorrateo_fuentes      set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.prorrateo_lineas       set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.valuaciones_nic41      set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.valuacion_nic41_lineas set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.accounting_entries     set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.accounting_entry_lines set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.journal_batches        set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.journal_lines          set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.erp_inventory_sync     set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.erp_cost_changes       set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.erp_journals           set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.erp_cost_center_sync   set connection_id = public.default_connection_id(company_id) where connection_id is null;
update public.record_history
   set connection_id = public.default_connection_id(company_id)
 where connection_id is null
   and table_name not in ('samplings', 'water_readings');

-- =====================================================================
-- 5. Secuenciales independientes por conexión (doc_counters)
--    Muestreos y Agua permanecen globales (connection_id IS NULL).
-- =====================================================================
alter table public.doc_counters
  add column if not exists id uuid default gen_random_uuid(),
  add column if not exists connection_id uuid references public.db_connections(id);

update public.doc_counters set id = gen_random_uuid() where id is null;
update public.doc_counters
   set connection_id = public.default_connection_id(company_id)
 where connection_id is null
   and kind not in ('samplings', 'water_readings');

alter table public.doc_counters drop constraint if exists doc_counters_pkey;
alter table public.doc_counters alter column id set not null;
alter table public.doc_counters add primary key (id);

create unique index if not exists doc_counters_global_uniq
  on public.doc_counters (company_id, kind)
  where connection_id is null;

create unique index if not exists doc_counters_conn_uniq
  on public.doc_counters (company_id, connection_id, kind)
  where connection_id is not null;

-- Sembrar contadores históricos de corrida_ajustes (mortalidad / cierre) si ya existen registros en AZ.
insert into public.doc_counters (company_id, connection_id, kind, last_number)
select company_id, connection_id, 'corrida_ajustes:' || kind, max(doc_number)
  from public.corrida_ajustes
 where connection_id is not null and doc_number is not null
 group by company_id, connection_id, kind
on conflict (company_id, connection_id, kind) where connection_id is not null
do update set last_number = greatest(doc_counters.last_number, excluded.last_number);

-- =====================================================================
-- 6. Reemplazo de constraints/índices únicos para soportar segregación A | B
-- =====================================================================
alter table public.feed_issues drop constraint if exists feed_issues_company_id_doc_number_key;
create unique index if not exists feed_issues_company_conn_doc_uniq
  on public.feed_issues (company_id, connection_id, doc_number);

drop index if exists public.feedings_doc_number_idx;
create unique index if not exists feedings_company_conn_doc_uniq
  on public.feedings (company_id, connection_id, doc_number)
  where doc_number is not null;

drop index if exists public.expenses_doc_number_idx;
create unique index if not exists expenses_company_conn_doc_uniq
  on public.expenses (company_id, connection_id, doc_number)
  where doc_number is not null;

drop index if exists public.harvests_doc_number_idx;
create unique index if not exists harvests_company_conn_doc_uniq
  on public.harvests (company_id, connection_id, doc_number)
  where doc_number is not null;

alter table public.bio_transfers drop constraint if exists bio_transfers_company_id_doc_number_key;
create unique index if not exists bio_transfers_company_conn_doc_uniq
  on public.bio_transfers (company_id, connection_id, doc_number);

create unique index if not exists prorrateos_company_conn_doc_uniq
  on public.prorrateos (company_id, connection_id, doc_number);

create unique index if not exists valuaciones_nic41_company_conn_doc_uniq
  on public.valuaciones_nic41 (company_id, connection_id, doc_number);

create unique index if not exists corrida_ajustes_company_conn_doc_uniq
  on public.corrida_ajustes (company_id, connection_id, kind, doc_number)
  where doc_number is not null;

alter table public.cost_periods drop constraint if exists cost_periods_pkey;
alter table public.cost_periods alter column connection_id set not null;
alter table public.cost_periods add primary key (company_id, connection_id, period);

alter table public.accounting_entries drop constraint if exists accounting_entries_company_id_source_source_id_key;
create unique index if not exists accounting_entries_company_conn_source_uniq
  on public.accounting_entries (company_id, connection_id, source, source_id);

alter table public.erp_journals drop constraint if exists erp_journals_company_id_month_source_part_key;
alter table public.erp_journals drop constraint if exists erp_journals_company_id_referencia_key;
create unique index if not exists erp_journals_company_conn_part_uniq
  on public.erp_journals (company_id, connection_id, month, source, part);
create unique index if not exists erp_journals_company_conn_ref_uniq
  on public.erp_journals (company_id, connection_id, referencia);

alter table public.erp_cost_center_sync drop constraint if exists erp_cost_center_sync_company_id_code_key;
create unique index if not exists erp_cost_center_sync_company_conn_code_uniq
  on public.erp_cost_center_sync (company_id, connection_id, code);
create unique index if not exists erp_cost_center_sync_center_conn_uniq
  on public.erp_cost_center_sync (cost_center_id, connection_id)
  where cost_center_id is not null;

-- Encolar la estructura actual de centros de costo en Conexión B (PL) y demás conexiones no-default
-- para que puedan sincronizarse en sus respectivos ERPs (saeccosn).
insert into public.erp_cost_center_sync (
  company_id, connection_id, cost_center_id, code, parent_code, name, level, movement, start_date, status, created_cedula
)
select s.company_id, target.id, s.cost_center_id, s.code, s.parent_code, s.name, s.level, s.movement, s.start_date,
       case when s.status = 'anulado' then 'anulado' else 'pendiente' end,
       s.created_cedula
  from public.erp_cost_center_sync s
  join public.db_connections target
    on target.company_id = s.company_id and target.id <> s.connection_id
 where s.connection_id = public.default_connection_id(s.company_id)
on conflict (company_id, connection_id, code) do nothing;

-- =====================================================================
-- 7. Índices de rendimiento (company_id, connection_id) en tablas clave
-- =====================================================================
create index if not exists feed_issues_comp_conn_date_idx       on public.feed_issues (company_id, connection_id, date desc);
create index if not exists feed_issue_lines_comp_conn_idx       on public.feed_issue_lines (company_id, connection_id);
create index if not exists stock_movements_comp_conn_idx        on public.stock_movements (company_id, connection_id, date desc);
create index if not exists feedings_comp_conn_cycle_idx         on public.feedings (company_id, connection_id, cycle_id);
create index if not exists harvests_comp_conn_cycle_idx         on public.harvests (company_id, connection_id, cycle_id);
create index if not exists harvest_cost_lines_comp_conn_idx     on public.harvest_cost_lines (company_id, connection_id);
create index if not exists cost_movements_comp_conn_period_idx  on public.cost_movements (company_id, connection_id, period);
create index if not exists cost_movements_comp_conn_center_idx  on public.cost_movements (company_id, connection_id, cost_center_id);
create index if not exists prorrateos_comp_conn_date_idx        on public.prorrateos (company_id, connection_id, date desc);
create index if not exists valuaciones_nic41_comp_conn_idx      on public.valuaciones_nic41 (company_id, connection_id, date desc);
create index if not exists accounting_entries_comp_conn_idx     on public.accounting_entries (company_id, connection_id, date desc);
create index if not exists accounting_entry_lines_comp_conn_idx on public.accounting_entry_lines (company_id, connection_id);
create index if not exists erp_inventory_sync_comp_conn_idx     on public.erp_inventory_sync (company_id, connection_id, status);
create index if not exists erp_cost_center_sync_comp_conn_idx   on public.erp_cost_center_sync (company_id, connection_id, status);
create index if not exists erp_journals_comp_conn_month_idx     on public.erp_journals (company_id, connection_id, month);
create index if not exists erp_cost_changes_comp_conn_idx       on public.erp_cost_changes (company_id, connection_id, detected_at desc);
create index if not exists warehouses_comp_conn_idx             on public.warehouses (company_id, connection_id);
create index if not exists product_accounts_comp_conn_idx       on public.product_accounts (company_id, connection_id);
create index if not exists record_history_comp_conn_idx         on public.record_history (company_id, connection_id, changed_at desc);

-- =====================================================================
-- 8. Vista prorrateo_pendientes con connection_id y doc_prefix
--    (las columnas existentes se mantienen en su orden original)
-- =====================================================================
create or replace view public.prorrateo_pendientes
with (security_invoker = true) as
select
  l.id as issue_line_id,
  l.company_id,
  h.id as issue_id,
  h.doc_number,
  h.date,
  h.farm_id,
  f.name as farm_name,
  l.item_code,
  l.item_name,
  l.qty,
  l.unit_name,
  l.subtotal as amount,
  h.connection_id,
  h.doc_prefix
from public.feed_issue_lines l
join public.feed_issues h on h.id = l.issue_id
left join public.farms f on f.id = h.farm_id
where l.cycle_id is null
  and h.status in ('confirmado', 'contabilizado')
  and not exists (
    select 1 from public.prorrateo_fuentes s
     where s.issue_line_id = l.id and s.active
  );

-- Registrar migración y refrescar caché de esquema PostgREST.
insert into public.schema_migrations (version, name)
values ('0071', 'segregacion_conexiones_esquema')
on conflict (version) do nothing;

notify pgrst, 'reload schema';
