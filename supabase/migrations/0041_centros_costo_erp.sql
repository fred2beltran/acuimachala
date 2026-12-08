-- 0041: crear en el ERP (tabla saeccosn) los centros de costo de la app (pedido de Freddy, 2026-12-08).
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0040. Se puede repetir.
--
-- Cada centro de la estructura nueva (camaronera, piscina o pre-criadero, corrida y sus etapas, e indirectos
-- 901–905) entra solo a una bitácora (erp_cost_center_sync) al crearse. La app la envía al ERP al crear la
-- camaronera, la piscina o la corrida, y el administrador la ve en Costos › Centros en el ERP.
-- Los centros que el ERP ya tenía (1.01., 1.02.…) quedan como histórico: la app no los toca.
--
-- Código en el ERP (como las filas reales de saeccosn):
--   niveles 2 a 4 = agrupadores, con punto final y sin movimiento   1.12.   1.12.001.   1.12.001.2601.
--   nivel 5 = etapa, sin punto y con movimiento                    1.12.001.2601.30
-- La camaronera «00» (por asignar) no se envía.
--
-- Modo (Bodega › Ajustes, inventory_settings.erp_cc_mode):
--   vista_previa (por defecto)  no escribe nada en el ERP; el administrador ve qué se crearía.
--   activo                      crea en el ERP lo pendiente (solo INSERT de lo que falta).
--   apagado                     no se envía ni se muestra vista previa.

alter table public.inventory_settings add column if not exists erp_cc_mode text not null default 'vista_previa';
alter table public.inventory_settings drop constraint if exists inventory_settings_erp_cc_mode_check;
alter table public.inventory_settings add constraint inventory_settings_erp_cc_mode_check
  check (erp_cc_mode in ('apagado', 'vista_previa', 'activo'));

create table if not exists public.erp_cost_center_sync (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references public.companies(id) on delete cascade,
  cost_center_id  uuid references public.cost_centers(id) on delete set null,
  code            text not null,          -- código en el ERP (ccosn_cod_ccosn)
  parent_code     text not null,          -- ccosn_cod_padr
  name            text not null,          -- ccosn_nom_ccosn
  level           int  not null check (level between 2 and 5),
  movement        int  not null check (movement in (0, 1)),
  start_date      date,                   -- ccosn_ini_ccosn (corrida y etapas)
  status          text not null default 'pendiente'
                  check (status in ('pendiente', 'enviado', 'existia', 'conflicto', 'error', 'anulado')),
  message         text,
  created_by      uuid references auth.users(id) on delete set null default auth.uid(),
  created_cedula  text,                   -- ccosn_cod_usuc: cédula de quien creó el centro en la app
  created_at      timestamptz not null default now(),
  attempts        int not null default 0,
  last_try_at     timestamptz,
  sent_at         timestamptz,
  sent_by         uuid references auth.users(id) on delete set null,
  erp_order       int,                    -- ccosn_ord_ccosn que tomó en el ERP
  unique (company_id, code)
);
create index if not exists erp_cost_center_sync_status on public.erp_cost_center_sync(company_id, status);
create index if not exists erp_cost_center_sync_center on public.erp_cost_center_sync(cost_center_id);

alter table public.erp_cost_center_sync enable row level security;
drop policy if exists erp_cost_center_sync_select on public.erp_cost_center_sync;
create policy erp_cost_center_sync_select on public.erp_cost_center_sync for select using (public.is_member(company_id));
revoke all on public.erp_cost_center_sync from anon;
grant select on public.erp_cost_center_sync to authenticated;
grant update (erp_cc_mode) on public.inventory_settings to authenticated;

-- Fila del ERP para un centro de la app (o nada si no se envía).
create or replace function public.erp_cc_row(cc public.cost_centers)
returns table (code text, parent_code text, name text, level int, movement int, start_date date)
language plpgsql stable security definer set search_path = public as $$
declare par_path text; under_cycle boolean;
begin
  if cc.depth not between 1 and 4 or cc.path not like '1.%' or split_part(cc.path, '.', 2) = '00' then return; end if;
  select p.path, (p.cycle_id is not null) into par_path, under_cycle from public.cost_centers p where p.id = cc.parent_id;
  code := cc.path || case when cc.depth < 4 then '.' else '' end;
  parent_code := par_path || '.';
  name := left(regexp_replace(trim(public.cost_upper_plain(cc.name)), '\s+', ' ', 'g'), 80);
  level := cc.depth + 1;
  movement := case when cc.depth = 4 then 1 else 0 end;
  start_date := case when cc.cycle_id is not null or (cc.kind = 'etapa' and under_cycle) then cc.valid_from end;
  return next;
end $$;

-- Pone (o actualiza, si aún no se envió) la fila de un centro en la bitácora.
create or replace function public.erp_cc_queue(cc public.cost_centers) returns void
language plpgsql security definer set search_path = public as $$
declare r record; ced text;
begin
  select * into r from public.erp_cc_row(cc);
  -- Si cambió el código (por ejemplo, otra camaronera), lo anterior sin enviar se descarta.
  delete from public.erp_cost_center_sync s
   where s.cost_center_id = cc.id and s.status in ('pendiente', 'error', 'anulado') and s.code is distinct from r.code;
  if r.code is null then return; end if;
  select m.cedula into ced from public.memberships m where m.company_id = cc.company_id and m.user_id = auth.uid();
  insert into public.erp_cost_center_sync as s (company_id, cost_center_id, code, parent_code, name, level, movement, start_date, created_cedula)
  values (cc.company_id, cc.id, r.code, r.parent_code, r.name, r.level, r.movement, r.start_date, ced)
  on conflict (company_id, code) do update
     set cost_center_id = excluded.cost_center_id,
         parent_code = case when s.status in ('pendiente', 'error', 'anulado') then excluded.parent_code else s.parent_code end,
         name        = case when s.status in ('pendiente', 'error', 'anulado') then excluded.name else s.name end,
         level       = case when s.status in ('pendiente', 'error', 'anulado') then excluded.level else s.level end,
         movement    = case when s.status in ('pendiente', 'error', 'anulado') then excluded.movement else s.movement end,
         start_date  = case when s.status in ('pendiente', 'error', 'anulado') then excluded.start_date else s.start_date end,
         created_cedula = coalesce(s.created_cedula, excluded.created_cedula),
         status  = case when s.status = 'anulado' then 'pendiente' else s.status end,
         message = case when s.status = 'anulado' then null else s.message end;
end $$;

create or replace function public.erp_cc_on_center() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    -- Corrida anulada: lo que no llegó al ERP ya no se envía; lo que ya está en el ERP queda allá.
    update public.erp_cost_center_sync
       set status = case when status in ('pendiente', 'error') then 'anulado' else status end,
           message = case when status in ('pendiente', 'error') then 'Se anuló en la app antes de enviarse'
                          else 'Se anuló en la app; en el ERP sigue creado' end
     where cost_center_id = old.id;
    return old;
  end if;
  perform public.erp_cc_queue(new);
  return new;
end $$;
drop trigger if exists erp_cc_on_center on public.cost_centers;
create trigger erp_cc_on_center after insert or update of path, name, depth, cycle_id, valid_from on public.cost_centers
  for each row execute function public.erp_cc_on_center();
drop trigger if exists erp_cc_on_center_delete on public.cost_centers;
create trigger erp_cc_on_center_delete before delete on public.cost_centers
  for each row execute function public.erp_cc_on_center();

-- Pendientes de la empresa para enviar (también los que dieron error, para reintentar).
create or replace function public.erp_cc_pending(p_company uuid)
returns setof public.erp_cost_center_sync
language sql stable security definer set search_path = public as $$
  select s.* from public.erp_cost_center_sync s
   where s.company_id = p_company and public.is_member(p_company) and s.status in ('pendiente', 'error')
   order by s.level, s.code
$$;

-- Guarda lo que respondió el ERP: [{ "codigo", "estado", "mensaje", "orden" }].
create or replace function public.erp_cc_result(p_company uuid, p_results jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.is_member(p_company) then raise exception 'Sin acceso a la empresa' using errcode = '42501'; end if;
  update public.erp_cost_center_sync s
     set status = r.estado,
         message = left(r.mensaje, 300),
         erp_order = coalesce(r.orden, s.erp_order),
         attempts = s.attempts + 1,
         last_try_at = now(),
         sent_at = case when r.estado = 'enviado' then now() else s.sent_at end,
         sent_by = case when r.estado = 'enviado' then auth.uid() else s.sent_by end
    from jsonb_to_recordset(p_results) as r(codigo text, estado text, mensaje text, orden int)
   where s.company_id = p_company and s.code = r.codigo and s.status in ('pendiente', 'error')
     and r.estado in ('enviado', 'existia', 'conflicto', 'error');
  get diagnostics n = row_count;
  return n;
end $$;

-- Falla de conexión: todos los pendientes quedan con el mismo motivo (siguen para reintentar).
create or replace function public.erp_cc_failed(p_company uuid, p_message text) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.is_member(p_company) then raise exception 'Sin acceso a la empresa' using errcode = '42501'; end if;
  update public.erp_cost_center_sync
     set status = 'error', message = left(p_message, 300), attempts = attempts + 1, last_try_at = now()
   where company_id = p_company and status in ('pendiente', 'error');
  get diagnostics n = row_count;
  return n;
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.erp_cc_row(public.cost_centers)', 'public.erp_cc_queue(public.cost_centers)',
                           'public.erp_cc_pending(uuid)', 'public.erp_cc_result(uuid, jsonb)', 'public.erp_cc_failed(uuid, text)'] loop
    execute format('revoke execute on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke execute on function %s from anon', f); end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function public.erp_cc_pending(uuid) to authenticated;
    grant execute on function public.erp_cc_result(uuid, jsonb) to authenticated;
    grant execute on function public.erp_cc_failed(uuid, text) to authenticated;
  end if;
end $$;

-- Lo que ya existe en la app entra a la bitácora como pendiente (no se envía hasta activar el modo).
do $$
declare c public.cost_centers;
begin
  for c in select * from public.cost_centers where depth between 1 and 4 order by depth, path loop
    perform public.erp_cc_queue(c);
  end loop;
end $$;

insert into public.schema_migrations (version, name) values ('0041', 'centros_costo_erp') on conflict (version) do nothing;
