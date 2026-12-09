-- 0042: grabar en el ERP las salidas de bodega de la app como egreso (saeminv + saedmov) (pedido de Freddy, 2026-12-09):
-- descargos (alimento e insumos, con o sin centro de costo) y siembras con larva del ERP.
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0041. Se puede repetir.
--
-- Cada descargo que se graba (confirmado) y cada siembra entran solos a una bitácora (erp_inventory_sync). La app
-- los envía al ERP en el momento de grabarlos, uno por uno; el administrador ve el estado, la vista previa y
-- Reintentar en el detalle del descargo y en Bodega › Egresos en el ERP.
-- Cuando el ERP lo acepta, el descargo pasa a «Contabilizado» con el número del egreso (erp_doc) y ya no se
-- anula en la app; la siembra ya no se cambia ni la corrida se anula. Lo grabado antes de esta migración no se envía.
--
-- Modo (inventory_settings.erp_inv_mode):
--   vista_previa (por defecto)  no escribe nada en el ERP; el administrador ve qué se grabaría.
--   activo                      graba en el ERP cada descargo al confirmarlo.
--   apagado                     no se envía ni se muestra vista previa.
-- Transacción del ERP (inventory_settings.erp_inv_tran): C001 por defecto.

alter table public.inventory_settings add column if not exists erp_inv_mode text not null default 'vista_previa';
alter table public.inventory_settings drop constraint if exists inventory_settings_erp_inv_mode_check;
alter table public.inventory_settings add constraint inventory_settings_erp_inv_mode_check
  check (erp_inv_mode in ('apagado', 'vista_previa', 'activo'));
alter table public.inventory_settings add column if not exists erp_inv_tran text not null default 'C001';
alter table public.inventory_settings drop constraint if exists inventory_settings_erp_inv_tran_check;
alter table public.inventory_settings add constraint inventory_settings_erp_inv_tran_check
  check (erp_inv_tran ~ '^[A-Z0-9]{1,5}$');
grant update (erp_inv_mode, erp_inv_tran) on public.inventory_settings to authenticated;

create table if not exists public.erp_inventory_sync (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null references public.companies(id) on delete cascade,
  source         text not null default 'descargo' check (source in ('descargo', 'siembra')),
  issue_id       uuid unique references public.feed_issues(id) on delete cascade,   -- descargo de bodega
  cycle_id       uuid unique references public.cycles(id) on delete set null,       -- siembra (larva de la corrida)
  status         text not null default 'pendiente'
                 check (status in ('pendiente', 'enviado', 'existia', 'error', 'anulado')),
  message        text,
  created_cedula text,                   -- minv_cod_empl: cédula de quien grabó el movimiento
  created_at     timestamptz not null default now(),
  attempts       int not null default 0,
  last_try_at    timestamptz,
  sent_at        timestamptz,
  sent_by        uuid references auth.users(id) on delete set null,
  erp_tran       text,                   -- minv_cod_tran usada
  erp_num_comp   int,                    -- minv_num_comp que dio el ERP
  erp_num_sec    text,                   -- minv_num_sec (secuencial de saedefi)
  erp_total      numeric(18,2),
  erp_lines      jsonb,                  -- costo, unidad y saldos que usó el ERP en cada línea
  reference      text,                   -- referencia de la app en el egreso (minv_cm2_minv)
  erp_voided_at  timestamptz,            -- anulado también en el ERP (minv_est_minv = '0')
  erp_voided_by  uuid references auth.users(id) on delete set null
);
alter table public.erp_inventory_sync add column if not exists erp_voided_at timestamptz;
alter table public.erp_inventory_sync add column if not exists erp_voided_by uuid references auth.users(id) on delete set null;
create index if not exists erp_inventory_sync_status on public.erp_inventory_sync(company_id, status);

alter table public.erp_inventory_sync enable row level security;
drop policy if exists erp_inventory_sync_select on public.erp_inventory_sync;
create policy erp_inventory_sync_select on public.erp_inventory_sync for select using (public.is_member(company_id));
revoke all on public.erp_inventory_sync from anon;
grant select on public.erp_inventory_sync to authenticated;

create or replace function public.erp_inv_cedula(cid uuid, uid uuid) returns text
language sql stable security definer set search_path = public as $$
  select m.cedula from public.memberships m where m.company_id = cid and m.user_id = uid
$$;

-- Descargo: al grabarse entra a la bitácora; si se anula antes de enviarse, ya no se envía.
create or replace function public.erp_inv_on_issue() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'confirmado' and old.status is distinct from 'confirmado' then
    insert into public.erp_inventory_sync as s (company_id, source, issue_id, created_cedula, reference)
    values (new.company_id, 'descargo', new.id, public.erp_inv_cedula(new.company_id, coalesce(new.confirmed_by, auth.uid())),
            'ACUIMACHALA ' || public.feed_issue_label(new.doc_number))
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
drop trigger if exists erp_inv_on_issue on public.feed_issues;
create trigger erp_inv_on_issue after update of status on public.feed_issues
  for each row execute function public.erp_inv_on_issue();

-- Siembra con larva del ERP: entra a la bitácora al sembrar. Ya grabada en el ERP, la larva no se cambia ni la
-- corrida se anula en la app (se corrige en el ERP).
create or replace function public.erp_inv_on_cycle() returns trigger
language plpgsql security definer set search_path = public as $$
declare sent boolean;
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
    insert into public.erp_inventory_sync as s (company_id, source, cycle_id, created_cedula, reference)
    values (new.company_id, 'siembra', new.id, public.erp_inv_cedula(new.company_id, auth.uid()),
            'ACUIMACHALA SIEMBRA ' || coalesce((select c.path from public.cost_centers c where c.cycle_id = new.id order by c.depth limit 1), new.id::text))
    on conflict (cycle_id) do update
       set status = case when s.status = 'anulado' then 'pendiente' else s.status end,
           created_cedula = coalesce(s.created_cedula, excluded.created_cedula);
  end if;
  return new;
end $$;
drop trigger if exists erp_inv_on_cycle on public.cycles;
create trigger erp_inv_on_cycle after insert or update of larvae_item_code, larvae_qty, larvae_warehouse_id, stocking_date, pond_id on public.cycles
  for each row execute function public.erp_inv_on_cycle();
drop trigger if exists erp_inv_on_cycle_delete on public.cycles;
create trigger erp_inv_on_cycle_delete before delete on public.cycles
  for each row execute function public.erp_inv_on_cycle();

-- Datos del movimiento tal como van al ERP (el agente completa usuario, ejercicio, secuencial, stock, costo y unidad).
drop function if exists public.erp_inv_payload(uuid);
create or replace function public.erp_inv_payload(p_sync uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s public.erp_inventory_sync; h public.feed_issues; c record; w public.warehouses;
begin
  select * into s from public.erp_inventory_sync where id = p_sync;
  if not found or not public.is_member(s.company_id) then return null; end if;
  if s.source = 'descargo' then
    select * into h from public.feed_issues where id = s.issue_id;
    select * into w from public.warehouses where id = h.warehouse_id;
    return jsonb_build_object(
      'sync_id', s.id, 'source', s.source, 'issue_id', h.id,
      'documento',   public.feed_issue_label(h.doc_number),
      'referencia',  s.reference,
      'fecha',       to_char(h.date, 'YYYY-MM-DD'),
      'bodega',      trim(w.erp_code),
      'bodega_nombre', w.name,
      'cedula',      s.created_cedula,
      'observacion', left(coalesce(nullif(trim(h.notes), ''), nullif(trim(h.reference), ''), 'Descargo ' || public.feed_issue_label(h.doc_number)), 255),
      'lineas', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'producto', l.item_code,
                 'nombre',   l.item_name,
                 'cantidad', l.qty,
                 'costo_app', l.unit_cost,
                 'centro',   case when l.cycle_id is not null then public.stage_center_code(l.cycle_id, l.phase_code) end,
                 'cuenta',   (public.product_account_for(h.company_id, l.item_code, 'descargo')).credit_account)
               order by l.line_no)
          from public.feed_issue_lines l where l.issue_id = h.id), '[]'::jsonb));
  end if;
  select cy.*, p.name as pond_name, f.name as farm_name into c
    from public.cycles cy left join public.ponds p on p.id = cy.pond_id left join public.farms f on f.id = p.farm_id
   where cy.id = s.cycle_id;
  if not found then return null; end if;
  select * into w from public.warehouses where id = c.larvae_warehouse_id;
  return jsonb_build_object(
    'sync_id', s.id, 'source', s.source, 'cycle_id', c.id,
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
      'cuenta', (public.product_account_for(c.company_id, c.larvae_item_code, 'siembra')).credit_account)));
end $$;

-- Pendientes de la empresa (también los que dieron error, para reintentar); p_sync limita a uno.
drop function if exists public.erp_inv_pending(uuid, uuid);
create or replace function public.erp_inv_pending(p_company uuid, p_sync uuid default null)
returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(public.erp_inv_payload(s.id) order by s.created_at), '[]'::jsonb)
    from public.erp_inventory_sync s
   where s.company_id = p_company and public.is_member(p_company) and s.status in ('pendiente', 'error')
     and (p_sync is null or s.id = p_sync)
$$;

-- Guarda lo que respondió el ERP. Un descargo grabado pasa a «Contabilizado» con el número del egreso.
drop function if exists public.erp_inv_result(uuid, uuid, jsonb);
create or replace function public.erp_inv_result(p_company uuid, p_sync uuid, p_result jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare st text := p_result->>'estado'; doc text; s public.erp_inventory_sync; hdr public.feed_issues;
begin
  if not public.is_member(p_company) then raise exception 'Sin acceso a la empresa' using errcode = '42501'; end if;
  if st is null or st not in ('enviado', 'existia', 'error') then raise exception 'Estado no válido: %', st; end if;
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
   where x.company_id = p_company and x.id = p_sync and x.status in ('pendiente', 'error')
  returning * into s;
  if not found or st = 'error' or s.issue_id is null then return; end if;

  select * into hdr from public.feed_issues where id = s.issue_id and company_id = p_company for update;
  if hdr.status <> 'confirmado' then return; end if;
  doc := coalesce(s.erp_tran, 'C001') || ' ' || coalesce(s.erp_num_sec, '') || coalesce(' · comp. ' || s.erp_num_comp, '');
  update public.feed_issues set status = 'contabilizado', posted_at = now(), posted_by = auth.uid(), erp_doc = doc where id = s.issue_id;
  perform public.feed_issue_log(s.issue_id, 'contabilizar', jsonb_build_object('status', 'confirmado'),
                                jsonb_build_object('status', 'contabilizado', 'erp_doc', doc));
end $$;

-- Falla de conexión: queda con el motivo, para reintentar.
drop function if exists public.erp_inv_failed(uuid, uuid, text);
create or replace function public.erp_inv_failed(p_company uuid, p_sync uuid, p_message text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_member(p_company) then raise exception 'Sin acceso a la empresa' using errcode = '42501'; end if;
  update public.erp_inventory_sync
     set status = 'error', message = left(p_message, 500), attempts = attempts + 1, last_try_at = now()
   where company_id = p_company and id = p_sync and status in ('pendiente', 'error');
end $$;

-- Anular un descargo que ya está en el ERP (Freddy, 2026-12-09): primero se anula allá (solo si sigue pendiente de
-- contabilizar) y luego aquí. Esta revisión corre antes de tocar el ERP, para no anular allá algo que la app rechazaría.
create or replace function public.erp_inv_void_check(p_issue uuid, p_reason text) returns uuid
language plpgsql stable security definer set search_path = public as $$
declare h public.feed_issues; s public.erp_inventory_sync; n int;
begin
  select * into h from public.feed_issues where id = p_issue;
  if not found or not public.is_member(h.company_id) then raise exception 'No se encontró el descargo'; end if;
  if not public.is_admin(h.company_id) then raise exception 'Solo la administración puede anular un descargo que ya está en el ERP' using errcode = '42501'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Escribe el motivo de la anulación'; end if;
  select * into s from public.erp_inventory_sync where issue_id = p_issue and status in ('enviado', 'existia');
  if not found then return null; end if;   -- no está en el ERP: se anula como siempre
  select r.doc_number into n from public.prorrateo_fuentes f join public.prorrateos r on r.id = f.prorrateo_id
    join public.feed_issue_lines l on l.id = f.issue_line_id where l.issue_id = p_issue and f.active limit 1;
  if found then
    raise exception 'Este descargo ya se prorrateó (PRO-%): anula primero el prorrateo en Costos › Prorrateo', lpad(n::text, 6, '0');
  end if;
  if s.erp_num_comp is null then raise exception 'Falta el número de comprobante del ERP de este descargo'; end if;
  return s.id;
end $$;

-- Lo que respondió el ERP al anular: anulado o ya_anulado dejan anular en la app.
create or replace function public.erp_inv_voided(p_company uuid, p_sync uuid, p_result jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin(p_company) then raise exception 'Solo la administración' using errcode = '42501'; end if;
  update public.erp_inventory_sync
     set message = left(p_result->>'mensaje', 500), last_try_at = now(),
         erp_voided_at = case when p_result->>'estado' in ('anulado', 'ya_anulado') then now() else erp_voided_at end,
         erp_voided_by = case when p_result->>'estado' in ('anulado', 'ya_anulado') then auth.uid() else erp_voided_by end
   where company_id = p_company and id = p_sync;
end $$;

-- Anular descargo: como en 0018, y además uno «Contabilizado» que ya se anuló en el ERP.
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
  elsif hdr.status = 'confirmado'
     or (hdr.status = 'contabilizado' and exists (select 1 from public.erp_inventory_sync where issue_id = p_id and erp_voided_at is not null)) then
    if not public.is_admin(hdr.company_id) then
      raise exception 'Solo la administración puede anular un descargo grabado' using errcode = '42501';
    end if;
    perform set_config('acui.descargo', '1', true);
    update public.feedings set voided_at = now(), void_reason = 'Descargo ' || label || ' anulado: ' || trim(p_reason)
     where issue_line_id in (select id from public.feed_issue_lines where issue_id = p_id) and voided_at is null;
    perform set_config('acui.descargo', '', true);
    insert into public.stock_movements(company_id, warehouse_id, item_code, date, kind, qty, unit_cost, issue_id, line_id)
    select hdr.company_id, hdr.warehouse_id, item_code, current_date, 'reverso', qty, unit_cost, p_id, id
      from public.feed_issue_lines where issue_id = p_id;
  elsif hdr.status = 'contabilizado' and exists (select 1 from public.erp_inventory_sync where issue_id = p_id and status in ('enviado', 'existia')) then
    raise exception 'El descargo % está en el ERP: se anula primero allá (lo hace la app al anular)', label;
  else
    raise exception 'El descargo % está % y ya no se puede anular aquí', label, hdr.status;
  end if;
  update public.feed_issues set status = 'anulado', voided_at = now(), voided_by = auth.uid(), void_reason = trim(p_reason) where id = p_id;
  perform public.feed_issue_log(p_id, 'anular', jsonb_build_object('status', hdr.status), jsonb_build_object('status', 'anulado', 'void_reason', trim(p_reason)));
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.erp_inv_void_check(uuid, text)', 'public.erp_inv_voided(uuid, uuid, jsonb)', 'public.erp_inv_cedula(uuid, uuid)', 'public.erp_inv_payload(uuid)', 'public.erp_inv_pending(uuid, uuid)',
                           'public.erp_inv_result(uuid, uuid, jsonb)', 'public.erp_inv_failed(uuid, uuid, text)'] loop
    execute format('revoke execute on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke execute on function %s from anon', f); end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function public.erp_inv_pending(uuid, uuid) to authenticated;
    grant execute on function public.erp_inv_result(uuid, uuid, jsonb) to authenticated;
    grant execute on function public.erp_inv_failed(uuid, uuid, text) to authenticated;
    grant execute on function public.erp_inv_void_check(uuid, text) to authenticated;
    grant execute on function public.erp_inv_voided(uuid, uuid, jsonb) to authenticated;
  end if;
end $$;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0042', 'descargos_erp') on conflict (version) do nothing;
