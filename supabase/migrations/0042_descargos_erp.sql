-- 0042: grabar los descargos de bodega en el ERP como egreso (saeminv + saedmov) (pedido de Freddy, 2026-12-09).
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0041. Se puede repetir.
--
-- Cada descargo que se graba (confirmado) entra solo a una bitácora (erp_inventory_sync). La app lo envía al ERP
-- al grabarlo y el administrador lo ve en Bodega › Egresos en el ERP, con Reintentar y vista previa.
-- Cuando el ERP lo acepta, el descargo pasa a «Contabilizado» con el número del egreso (erp_doc) y ya no se
-- anula en la app (se anula en el ERP). Los descargos grabados antes de esta migración no se envían.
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
  issue_id       uuid not null unique references public.feed_issues(id) on delete cascade,
  status         text not null default 'pendiente'
                 check (status in ('pendiente', 'enviado', 'existia', 'error', 'anulado')),
  message        text,
  created_cedula text,                   -- minv_cod_empl: cédula de quien grabó el descargo
  created_at     timestamptz not null default now(),
  attempts       int not null default 0,
  last_try_at    timestamptz,
  sent_at        timestamptz,
  sent_by        uuid references auth.users(id) on delete set null,
  erp_tran       text,                   -- minv_cod_tran usada
  erp_num_comp   int,                    -- minv_num_comp que dio el ERP
  erp_num_sec    text,                   -- minv_num_sec (secuencial de saedefi)
  erp_total      numeric(18,2),
  erp_lines      jsonb                   -- costo, unidad y saldos que usó el ERP en cada línea
);
create index if not exists erp_inventory_sync_status on public.erp_inventory_sync(company_id, status);

alter table public.erp_inventory_sync enable row level security;
drop policy if exists erp_inventory_sync_select on public.erp_inventory_sync;
create policy erp_inventory_sync_select on public.erp_inventory_sync for select using (public.is_member(company_id));
revoke all on public.erp_inventory_sync from anon;
grant select on public.erp_inventory_sync to authenticated;

-- Al grabar un descargo entra a la bitácora; si se anula antes de enviarse, ya no se envía.
create or replace function public.erp_inv_on_issue() returns trigger
language plpgsql security definer set search_path = public as $$
declare ced text;
begin
  if new.status = 'confirmado' and old.status is distinct from 'confirmado' then
    select m.cedula into ced from public.memberships m
     where m.company_id = new.company_id and m.user_id = coalesce(new.confirmed_by, auth.uid());
    insert into public.erp_inventory_sync as s (company_id, issue_id, created_cedula)
    values (new.company_id, new.id, ced)
    on conflict (issue_id) do update
       set status = case when s.status = 'anulado' then 'pendiente' else s.status end,
           created_cedula = coalesce(s.created_cedula, excluded.created_cedula);
  elsif new.status = 'anulado' and old.status is distinct from 'anulado' then
    update public.erp_inventory_sync
       set status = 'anulado', message = 'Se anuló en la app antes de enviarse'
     where issue_id = new.id and status in ('pendiente', 'error');
  end if;
  return new;
end $$;
drop trigger if exists erp_inv_on_issue on public.feed_issues;
create trigger erp_inv_on_issue after update of status on public.feed_issues
  for each row execute function public.erp_inv_on_issue();

-- Datos del descargo tal como van al ERP (el agente completa usuario, ejercicio, secuencial, stock, costo y unidad).
create or replace function public.erp_inv_payload(p_issue uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'issue_id',    h.id,
    'documento',   public.feed_issue_label(h.doc_number),
    'referencia',  'ACUIMACHALA ' || public.feed_issue_label(h.doc_number),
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
        from public.feed_issue_lines l where l.issue_id = h.id), '[]'::jsonb))
  from public.feed_issues h
  join public.erp_inventory_sync s on s.issue_id = h.id
  left join public.warehouses w on w.id = h.warehouse_id
  where h.id = p_issue and public.is_member(h.company_id)
$$;

-- Pendientes de la empresa (también los que dieron error, para reintentar); p_issue limita a uno.
create or replace function public.erp_inv_pending(p_company uuid, p_issue uuid default null)
returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(public.erp_inv_payload(s.issue_id) order by s.created_at), '[]'::jsonb)
    from public.erp_inventory_sync s
   where s.company_id = p_company and public.is_member(p_company) and s.status in ('pendiente', 'error')
     and (p_issue is null or s.issue_id = p_issue)
$$;

-- Guarda lo que respondió el ERP para un descargo. Si quedó grabado, el descargo pasa a «Contabilizado».
create or replace function public.erp_inv_result(p_company uuid, p_issue uuid, p_result jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare st text := p_result->>'estado'; doc text; hdr public.feed_issues;
begin
  if not public.is_member(p_company) then raise exception 'Sin acceso a la empresa' using errcode = '42501'; end if;
  if st not in ('enviado', 'existia', 'error') then raise exception 'Estado no válido: %', st; end if;
  update public.erp_inventory_sync s
     set status = st,
         message = left(p_result->>'mensaje', 500),
         attempts = s.attempts + 1,
         last_try_at = now(),
         erp_tran = coalesce(p_result->>'transaccion', s.erp_tran),
         erp_num_comp = coalesce((p_result->>'num_comp')::int, s.erp_num_comp),
         erp_num_sec = coalesce(p_result->>'num_sec', s.erp_num_sec),
         erp_total = case when st = 'enviado' then (p_result->>'total')::numeric else s.erp_total end,
         erp_lines = case when st = 'enviado' then p_result->'lineas' else s.erp_lines end,
         sent_at = case when st in ('enviado', 'existia') then now() else s.sent_at end,
         sent_by = case when st in ('enviado', 'existia') then auth.uid() else s.sent_by end
   where s.company_id = p_company and s.issue_id = p_issue and s.status in ('pendiente', 'error');
  if not found or st = 'error' then return; end if;

  select * into hdr from public.feed_issues where id = p_issue and company_id = p_company for update;
  if hdr.status <> 'confirmado' then return; end if;
  doc := coalesce(p_result->>'transaccion', 'C001') || ' ' || coalesce(p_result->>'num_sec', '')
         || coalesce(' · comp. ' || (p_result->>'num_comp'), '');
  update public.feed_issues set status = 'contabilizado', posted_at = now(), posted_by = auth.uid(), erp_doc = doc where id = p_issue;
  perform public.feed_issue_log(p_issue, 'contabilizar', jsonb_build_object('status', 'confirmado'),
                                jsonb_build_object('status', 'contabilizado', 'erp_doc', doc));
end $$;

-- Falla de conexión: el descargo queda con el motivo, para reintentar.
create or replace function public.erp_inv_failed(p_company uuid, p_issue uuid, p_message text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_member(p_company) then raise exception 'Sin acceso a la empresa' using errcode = '42501'; end if;
  update public.erp_inventory_sync
     set status = 'error', message = left(p_message, 500), attempts = attempts + 1, last_try_at = now()
   where company_id = p_company and issue_id = p_issue and status in ('pendiente', 'error');
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.erp_inv_payload(uuid)', 'public.erp_inv_pending(uuid, uuid)',
                           'public.erp_inv_result(uuid, uuid, jsonb)', 'public.erp_inv_failed(uuid, uuid, text)'] loop
    execute format('revoke execute on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke execute on function %s from anon', f); end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function public.erp_inv_pending(uuid, uuid) to authenticated;
    grant execute on function public.erp_inv_result(uuid, uuid, jsonb) to authenticated;
    grant execute on function public.erp_inv_failed(uuid, uuid, text) to authenticated;
  end if;
end $$;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0042', 'descargos_erp') on conflict (version) do nothing;
