-- 0063: diarios contables de la app al ERP (asiento en saeasto + saedasi por el agente 1.11).
--
-- Pedido de Freddy (2026-12-15): insertar los diarios en el ERP de forma transparente, sin pasar por Excel.
-- - inventory_settings.erp_asto_mode: apagado | vista_previa (por defecto) | activo.
-- - inventory_settings.erp_asto_tidu: tipo de diario del ERP (saetidu) por tipo de movimiento. Freddy: egresos 010
--   (descargo, siembra), ingresos 009 (cosecha); lo que no es inventario, 051 (Producción - Diarios).
-- - Freddy: el diario de descargos de bodega va en lote, uno por mes; siembra, cosecha, prorrateo y lo demás, uno por
--   movimiento, al registrarlo.
-- - inventory_settings.erp_asto_estado: estado con que entra el asiento (MY = mayorizado, como los asientos del ERP).
-- - erp_journals: cada asiento grabado en el ERP (el lote mensual de descargos, con partes 2, 3… si después entran más
--   descargos de ese mes, o el de un movimiento). Los movimientos enviados quedan como exportados y apuntan a su asiento.
--
-- Se ejecuta una vez en el editor SQL de Supabase. Se puede repetir.

alter table public.inventory_settings add column if not exists erp_asto_mode text not null default 'vista_previa';
alter table public.inventory_settings drop constraint if exists inventory_settings_erp_asto_mode_check;
alter table public.inventory_settings add constraint inventory_settings_erp_asto_mode_check
  check (erp_asto_mode in ('apagado', 'vista_previa', 'activo'));
alter table public.inventory_settings add column if not exists erp_asto_tidu jsonb not null default
  '{"descargo":"010","siembra":"010","cosecha":"009","transferencia":"051","prorrateo":"051","valor_razonable":"051","ajuste_corrida":"051"}'::jsonb;
alter table public.inventory_settings add column if not exists erp_asto_estado text not null default 'MY';
alter table public.inventory_settings drop constraint if exists inventory_settings_erp_asto_estado_check;
alter table public.inventory_settings add constraint inventory_settings_erp_asto_estado_check
  check (erp_asto_estado ~ '^[A-Z]{1,2}$');
grant update (erp_asto_mode, erp_asto_tidu, erp_asto_estado) on public.inventory_settings to authenticated;

create table if not exists public.erp_journals (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies(id) on delete cascade,
  month       text not null check (month ~ '^\d{4}-\d{2}$'),
  source      text not null,
  part        int  not null default 1 check (part >= 1),
  referencia  text not null,
  tidu        text not null,
  asto_code   text,
  status      text not null check (status in ('enviado', 'existia')),
  total       numeric(18,2) not null default 0,
  lines       int not null default 0,
  message     text,
  sent_by     uuid default auth.uid(),
  sent_at     timestamptz not null default now(),
  unique (company_id, referencia),
  unique (company_id, month, source, part)
);
alter table public.erp_journals enable row level security;
drop policy if exists erp_journals_select on public.erp_journals;
create policy erp_journals_select on public.erp_journals for select using (public.is_member(company_id));
grant select on public.erp_journals to authenticated;

alter table public.accounting_entries add column if not exists erp_journal_id uuid references public.erp_journals(id) on delete set null;
create index if not exists accounting_entries_erp_journal_idx on public.accounting_entries (erp_journal_id) where erp_journal_id is not null;

-- Siguiente parte del diario de un tipo en un mes (1 si aún no se envió ninguna).
create or replace function public.erp_journal_next_part(p_company uuid, p_month text, p_source text)
returns int language sql stable security definer set search_path = public as $$
  select case when public.is_member(p_company)
    then coalesce((select max(part) from public.erp_journals where company_id = p_company and month = p_month and source = p_source), 0) + 1 end;
$$;

-- Registra el asiento grabado en el ERP y marca sus movimientos como exportados (solo administración).
-- Solo marca los movimientos listos y sin exportar que se enviaron (p_entries), así un movimiento que entró
-- mientras se enviaba queda para la parte siguiente.
create or replace function public.erp_journal_record(
  p_company uuid, p_month text, p_source text, p_part int, p_referencia text, p_tidu text, p_code text,
  p_status text, p_total numeric, p_lines int, p_message text, p_entries uuid[]
) returns int language plpgsql security definer set search_path = public as $$
declare jid uuid; n int;
begin
  if not public.is_admin(p_company) then raise exception 'Solo la administración puede enviar diarios al ERP' using errcode = '42501'; end if;
  insert into public.erp_journals (company_id, month, source, part, referencia, tidu, asto_code, status, total, lines, message)
  values (p_company, p_month, p_source, p_part, p_referencia, p_tidu, p_code, p_status, p_total, p_lines, p_message)
  on conflict (company_id, referencia) do update set asto_code = excluded.asto_code, status = excluded.status, message = excluded.message
  returning id into jid;
  update public.accounting_entries
     set exported_at = coalesce(exported_at, now()), erp_journal_id = jid
   where company_id = p_company and id = any(p_entries) and status = 'listo' and exported_at is null;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.erp_journal_record(uuid, text, text, int, text, text, text, text, numeric, int, text, uuid[]) from public, anon;
grant execute on function public.erp_journal_record(uuid, text, text, int, text, text, text, text, numeric, int, text, uuid[]) to authenticated;
grant execute on function public.erp_journal_next_part(uuid, text, text) to authenticated;

insert into public.schema_migrations (version, name) values ('0063', 'diarios_erp') on conflict (version) do nothing;
