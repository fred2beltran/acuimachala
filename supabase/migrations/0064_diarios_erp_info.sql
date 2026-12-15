-- 0064: lo que el usuario necesita ver del asiento en el ERP (Freddy, 2026-12-15): tipo de diario y su nombre, código,
-- fecha, estado, usuario y hora en que se grabó, líneas y movimientos de inventario mayorizados.
-- erp_journals.info guarda lo que devolvió el agente al grabar; la pantalla puede además consultarlo en vivo.
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0063. Se puede repetir.

alter table public.erp_journals add column if not exists info jsonb;

drop function if exists public.erp_journal_record(uuid, text, text, int, text, text, text, text, numeric, int, text, uuid[]);
create or replace function public.erp_journal_record(
  p_company uuid, p_month text, p_source text, p_part int, p_referencia text, p_tidu text, p_code text,
  p_status text, p_total numeric, p_lines int, p_message text, p_entries uuid[], p_info jsonb default null
) returns int language plpgsql security definer set search_path = public as $$
declare jid uuid; n int;
begin
  if not public.is_admin(p_company) then raise exception 'Solo la administración puede enviar diarios al ERP' using errcode = '42501'; end if;
  insert into public.erp_journals (company_id, month, source, part, referencia, tidu, asto_code, status, total, lines, message, info)
  values (p_company, p_month, p_source, p_part, p_referencia, p_tidu, p_code, p_status, p_total, p_lines, p_message, p_info)
  on conflict (company_id, referencia) do update
     set asto_code = excluded.asto_code, status = excluded.status, message = excluded.message,
         info = coalesce(excluded.info, public.erp_journals.info)
  returning id into jid;
  update public.accounting_entries
     set exported_at = coalesce(exported_at, now()), erp_journal_id = jid
   where company_id = p_company and id = any(p_entries) and status = 'listo' and exported_at is null;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.erp_journal_record(uuid, text, text, int, text, text, text, text, numeric, int, text, uuid[], jsonb) from public, anon;
grant execute on function public.erp_journal_record(uuid, text, text, int, text, text, text, text, numeric, int, text, uuid[], jsonb) to authenticated;

-- Actualiza lo que se ve del asiento con una consulta en vivo al ERP (solo administración).
create or replace function public.erp_journal_set_info(p_company uuid, p_code text, p_info jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin(p_company) then raise exception 'Solo la administración' using errcode = '42501'; end if;
  update public.erp_journals set info = p_info where company_id = p_company and asto_code = p_code;
end $$;
revoke all on function public.erp_journal_set_info(uuid, text, jsonb) from public, anon;
grant execute on function public.erp_journal_set_info(uuid, text, jsonb) to authenticated;

insert into public.schema_migrations (version, name) values ('0064', 'diarios_erp_info') on conflict (version) do nothing;
