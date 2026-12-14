-- 0059: eliminación definitiva de tablas, funciones e históricos del proceso fallido anterior (liquidación CIF / 0053 y 0057).
--
-- El único proceso de prorrateo es el de descargos (0058), que lleva tanto Costos Directos (piscinas) como
-- Costos Indirectos (CIF 901–905) directamente al Activo Biológico (1.2.03.01.001) en su centro de costo.
-- Esta migración elimina por completo liquidaciones_cif, liquidacion_cif_lineas, sus funciones, movimientos,
-- diarios históricos, contadores y referencias en centro_cuentas y accounting_rebuild.
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0058. Se puede repetir.

do $$
declare cys uuid[]; cy uuid;
begin
  if to_regclass('public.liquidacion_cif_lineas') is not null then
    execute 'select coalesce(array_agg(distinct cycle_id), ''{}'') from public.liquidacion_cif_lineas' into cys;
  else
    cys := '{}';
  end if;
  delete from public.cost_movements where source_type = 'liquidacion_cif';
  delete from public.accounting_entry_lines l using public.accounting_entries e
   where e.id = l.entry_id and e.source = 'liquidacion_cif';
  delete from public.accounting_entries where source = 'liquidacion_cif';
  foreach cy in array cys loop
    if exists (select 1 from public.cycles where id = cy) then perform public.corrida_revalorar(cy); end if;
  end loop;
end $$;

drop function if exists public.liquidar_cif(uuid, jsonb);
drop function if exists public.anular_liquidacion_cif(uuid, text);
drop function if exists public.liquidacion_cif_vista(uuid, jsonb);
drop function if exists public.liquidacion_cif_saldos(uuid, uuid, date);
drop function if exists public.liquidacion_cif_pesos(uuid, uuid, date, text);
drop function if exists public.accounting_build_liquidacion_cif(uuid);
drop table if exists public.liquidacion_cif_lineas;
drop table if exists public.liquidaciones_cif;

alter table public.cost_movements drop constraint if exists cost_movements_source_type_check;
alter table public.cost_movements add constraint cost_movements_source_type_check
  check (source_type in ('feeding', 'stocking', 'expense', 'manual', 'traspaso', 'insumo', 'transferencia', 'prorrateo'));

alter table public.accounting_entries drop constraint if exists accounting_entries_source_check;
alter table public.accounting_entries add constraint accounting_entries_source_check
  check (source in ('descargo', 'siembra', 'cosecha', 'transferencia', 'prorrateo', 'ajuste_corrida'));

delete from public.doc_counters where kind = 'liquidaciones_cif';

create or replace function public.centro_cuentas(cid uuid, p_code text)
returns table(account text, name text, share numeric)
language sql stable security definer set search_path = public as $$
  with a as (select * from public.harvest_accounts(cid)),
  x as (
    select l.account_code as account, max(l.account_name) as name, sum(l.debit - l.credit) as amt
      from public.accounting_entry_lines l
      join public.accounting_entries e on e.id = l.entry_id
     where e.company_id = cid and e.status <> 'anulado'
       and e.source in ('descargo', 'siembra', 'prorrateo', 'transferencia')
       and l.account_code is not null and l.cost_center_code = p_code
       and l.account_code not in (select unnest(array[a.entero, a.cola, a.mortality, coalesce(a.close, '')]) from a)
     group by l.account_code
    having sum(l.debit - l.credit) > 0
  )
  select account, name, amt / sum(amt) over () from x
$$;

create or replace function public.accounting_rebuild(cid uuid, d1 date, d2 date) returns int
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  if not public.is_admin(cid) then raise exception 'Solo la administración puede generar diarios' using errcode = '42501'; end if;
  for r in select id from public.feed_issues where company_id = cid and date between d1 and d2 and status <> 'borrador' order by date, doc_number loop
    perform public.accounting_build_descargo(r.id); n := n + 1;
  end loop;
  for r in select id from public.cycles where company_id = cid and stocking_date between d1 and d2 and larvae_item_code is not null loop
    perform public.accounting_build_siembra(r.id); n := n + 1;
  end loop;
  for r in select id from public.bio_transfers where company_id = cid and date between d1 and d2 order by date, doc_number loop
    perform public.accounting_build_transfer(r.id); n := n + 1;
  end loop;
  for r in select id from public.prorrateos where company_id = cid and date between d1 and d2 order by date, doc_number loop
    perform public.accounting_build_prorrateo(r.id); n := n + 1;
  end loop;
  for r in select id from public.harvests where company_id = cid and date between d1 and d2 and (not legacy or voided_at is not null) order by date, created_at loop
    perform public.accounting_build_harvest(r.id); n := n + 1;
  end loop;
  for r in select id from public.cycles where company_id = cid and closed_at between d1 and d2 loop
    perform public.corrida_cierre(r.id); n := n + 1;
  end loop;
  for r in select id from public.corrida_ajustes where company_id = cid and date between d1 and d2 loop
    perform public.accounting_build_ajuste(r.id); n := n + 1;
  end loop;
  return n;
end $$;

revoke all on function public.centro_cuentas(uuid, text) from public, anon, authenticated;
grant execute on function public.accounting_rebuild(uuid, date, date) to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0059', 'limpiar_liquidacion_cif') on conflict (version) do nothing;
