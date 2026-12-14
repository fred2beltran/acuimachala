-- 0050: poner en la bitácora del ERP una cosecha que no entró sola (pedido de Freddy, 2026-12-14: COS-000007 no
-- llegó al ERP y la app no decía nada).
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0049. Se puede repetir.
--
-- La cosecha entra sola a la bitácora (erp_inventory_sync) al quedar valorada, pero solo desde 0049: una cosecha
-- registrada entre 0048 y 0049 nunca entró. Con esta función la administración la pone en la bitácora desde la
-- corrida (botón «Enviar al ERP»); si aún no tiene costo, la valora otra vez antes.
-- No pone nada en la bitácora por su cuenta: cada cosecha se envía a pedido.

create or replace function public.erp_inv_harvest_enqueue(p_harvest uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare h public.harvests; sid uuid;
begin
  select * into h from public.harvests where id = p_harvest;
  if not found or not public.is_member(h.company_id) then raise exception 'No se encontró la cosecha'; end if;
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
  insert into public.erp_inventory_sync as s (company_id, source, harvest_id, created_cedula, reference)
  values (h.company_id, 'cosecha', h.id, public.erp_inv_cedula(h.company_id, coalesce(h.created_by, auth.uid())),
          'ACUIMACHALA ' || public.harvest_label(h.doc_number))
  on conflict (harvest_id) do update
     set status = case when s.status = 'anulado' and s.erp_voided_at is null then 'pendiente' else s.status end,
         created_cedula = coalesce(s.created_cedula, excluded.created_cedula)
  returning id into sid;
  return sid;
end $$;

do $$
begin
  revoke execute on function public.erp_inv_harvest_enqueue(uuid) from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke execute on function public.erp_inv_harvest_enqueue(uuid) from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then grant execute on function public.erp_inv_harvest_enqueue(uuid) to authenticated; end if;
end $$;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0050', 'cosecha_erp_estado') on conflict (version) do nothing;
