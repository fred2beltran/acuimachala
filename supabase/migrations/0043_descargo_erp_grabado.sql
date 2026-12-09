-- 0043: un descargo integrado al inventario del ERP sigue «Grabado» (Freddy, 2026-12-09).
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0042. Se puede repetir.
--
-- El registro es directo en la app y en el ERP: al integrarse al ERP el descargo ya no pasa a «Contabilizado».
-- Queda «Grabado» con el número del egreso (erp_doc); que está en el ERP se ve en el detalle para administración y
-- en Bodega › En el ERP. Los que 0042 había pasado a «Contabilizado» vuelven a «Grabado».
-- Un descargo que está en el ERP no se anula sin anularlo primero allá (la app lo hace al anular).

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
  -- Sigue «Grabado» (confirmado): solo se anota el número del egreso en el ERP.
  doc := coalesce(s.erp_tran, 'C001') || ' ' || coalesce(s.erp_num_sec, '') || coalesce(' · comp. ' || s.erp_num_comp, '');
  update public.feed_issues set erp_doc = doc where id = s.issue_id;
end $$;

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
    insert into public.stock_movements(company_id, warehouse_id, item_code, date, kind, qty, unit_cost, issue_id, line_id)
    select hdr.company_id, hdr.warehouse_id, item_code, current_date, 'reverso', qty, unit_cost, p_id, id
      from public.feed_issue_lines where issue_id = p_id;
  else
    raise exception 'El descargo % está % y ya no se puede anular aquí', label, hdr.status;
  end if;
  update public.feed_issues set status = 'anulado', voided_at = now(), voided_by = auth.uid(), void_reason = trim(p_reason) where id = p_id;
  perform public.feed_issue_log(p_id, 'anular', jsonb_build_object('status', hdr.status), jsonb_build_object('status', 'anulado', 'void_reason', trim(p_reason)));
end $$;

-- Los que se integraron con 0042 vuelven a «Grabado» (los marcados a mano como contabilizados no se tocan).
update public.feed_issues h
   set status = 'confirmado', posted_at = null, posted_by = null
  from public.erp_inventory_sync s
 where s.issue_id = h.id and s.status in ('enviado', 'existia') and h.status = 'contabilizado';

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0043', 'descargo_erp_grabado') on conflict (version) do nothing;
