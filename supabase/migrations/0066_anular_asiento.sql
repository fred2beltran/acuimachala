-- 0066: anular desde la app los asientos que la app grabó en el ERP (Freddy, 2026-12-15).
-- El agente 1.13 anula en el ERP (copia a saeasto_an/saedasi_an, estado AN, inventario a pendiente de contabilizar);
-- aquí la app lo registra: el asiento queda «anulado» y sus movimientos vuelven a «pendiente de enviar» (conservan el
-- enlace al asiento anulado para mostrarlo hasta que se envíen de nuevo). Repetible.
alter table public.erp_journals drop constraint if exists erp_journals_status_check;
alter table public.erp_journals add constraint erp_journals_status_check check (status in ('enviado', 'existia', 'anulado'));
alter table public.erp_journals add column if not exists voided_at timestamptz;
alter table public.erp_journals add column if not exists voided_by uuid;

create or replace function public.erp_journal_void(p_company uuid, p_journal uuid, p_message text default null)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.is_admin(p_company) then raise exception 'Solo la administración puede anular asientos en el ERP' using errcode = '42501'; end if;
  update public.erp_journals
     set status = 'anulado', voided_at = now(), voided_by = auth.uid(), message = coalesce(p_message, message),
         -- La referencia queda libre para volver a enviar el mismo diario.
         referencia = referencia || ' · ANULADO ' || to_char(now(), 'YYYYMMDDHH24MISS'),
         info = coalesce(info, '{}'::jsonb) || jsonb_build_object('estado', 'AN', 'estado_nombre', 'Anulado')
   where company_id = p_company and id = p_journal and status <> 'anulado';
  if not found then return 0; end if;
  update public.accounting_entries set exported_at = null
   where company_id = p_company and erp_journal_id = p_journal and exported_at is not null;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.erp_journal_void(uuid, uuid, text) from public, anon;
grant execute on function public.erp_journal_void(uuid, uuid, text) to authenticated;

insert into public.schema_migrations (version, name) values ('0066', 'anular_asiento') on conflict (version) do nothing;
