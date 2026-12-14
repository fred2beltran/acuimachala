-- 0054: se quita la «Liquidación de CIF» de 0053 y el cuadre reconoce los prorrateos ya hechos (Freddy, 2026-12-14).
--
-- Freddy: los prorrateos ya están hechos y repartidos a los centros de costo; un segundo prorrateo no es válido. El
-- único prorrateo es el de descargos (Costos › Prorrateo): a las corridas o a los centros CIF 901–905. Esta
-- migración:
-- 1. Borra las liquidaciones de CIF que se hayan hecho (sus movimientos de costo, su diario LCI si no se exportó y su
--    efecto en cosechas y cierres, que se vuelven a calcular), las tablas y las funciones.
-- 2. Deja «Actualizar diarios» y las cuentas por centro sin la liquidación.
-- 3. Crea cuadre_libro(cid, hasta): el libro de costos de cada camaronera separado en corridas de piscinas (costo
--    directo), indirectos 901–905 (prorrateos a CIF), pre-criaderos y otros centros, para que el cuadre llegue al
--    mismo total que Costos (por ejemplo 10.248,68) sin diferencias.
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0052 (con o sin 0053). Se puede repetir.

-- 1. Liquidaciones hechas -----------------------------------------------------------------------------------------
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
   where e.id = l.entry_id and e.source = 'liquidacion_cif' and e.exported_at is null;
  delete from public.accounting_entries where source = 'liquidacion_cif' and exported_at is null;
  -- Un diario LCI ya exportado no se borra: queda anulado para revertirlo en el ERP.
  update public.accounting_entries set status = 'anulado', updated_at = now() where source = 'liquidacion_cif';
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
do $$ begin
  alter table public.accounting_entries drop constraint if exists accounting_entries_source_check;
  if exists (select 1 from public.accounting_entries where source = 'liquidacion_cif') then
    alter table public.accounting_entries add constraint accounting_entries_source_check
      check (source in ('descargo', 'siembra', 'cosecha', 'transferencia', 'prorrateo', 'ajuste_corrida', 'liquidacion_cif'));
  else
    alter table public.accounting_entries add constraint accounting_entries_source_check
      check (source in ('descargo', 'siembra', 'cosecha', 'transferencia', 'prorrateo', 'ajuste_corrida'));
  end if;
end $$;
delete from public.doc_counters where kind = 'liquidaciones_cif';

-- 2. Cuentas de un centro y «Actualizar diarios» sin la liquidación ------------------------------------------------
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

create or replace function public.corrida_cuentas_etapa(cyid uuid, p_stage text)
returns table(account text, name text, share numeric)
language sql stable security definer set search_path = public as $$
  select * from public.centro_cuentas((select company_id from public.cycles where id = cyid), public.corrida_centro(cyid, p_stage))
$$;

-- Primero los diarios de costos y al final cosechas y ajustes (reparten por las cuentas de los otros, 0052).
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

-- 3. Libro de costos por camaronera y tipo de centro, hasta una fecha -----------------------------------------------
-- kind: corridas (corridas de piscinas y sus etapas), indirectos (901–905 de la camaronera), precriaderos y otros
-- (cualquier otro centro de la camaronera, o de la empresa sin camaronera: farm_id nulo).
create or replace function public.cuadre_libro(cid uuid, hasta date)
returns table(farm_id uuid, kind text, saldo numeric)
language sql stable security definer set search_path = public as $$
  with farms as (select f.farm_id, f.path from public.cost_centers f where f.company_id = cid and f.farm_id is not null),
  corr as (
    select k.path, p.kind from public.cost_centers k join public.cycles y on y.id = k.cycle_id join public.ponds p on p.id = y.pond_id
     where k.company_id = cid
  ),
  m as (
    select c.path, sum(mv.amount) as saldo
      from public.cost_movements mv join public.cost_centers c on c.id = mv.cost_center_id
     where mv.company_id = cid and mv.date <= hasta and public.is_admin(cid)
     group by c.path
  )
  select fm.farm_id,
         case when pc.kind = 'precriadero' then 'precriaderos'
              when pc.path is not null then 'corridas'
              when fm.path is not null and split_part(substr(m.path, length(fm.path) + 2), '.', 1) between '901' and '905' then 'indirectos'
              else 'otros' end,
         round(sum(m.saldo), 2)
    from m
    left join lateral (select corr.path, corr.kind from corr where m.path = corr.path or m.path like corr.path || '.%' limit 1) pc on true
    left join lateral (select farms.farm_id, farms.path from farms where m.path = farms.path or m.path like farms.path || '.%' limit 1) fm on true
   group by 1, 2
  having round(sum(m.saldo), 2) <> 0
$$;

do $$ begin
  revoke all on function public.centro_cuentas(uuid, text) from public;
  revoke all on function public.cuadre_libro(uuid, date) from public;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public.centro_cuentas(uuid, text) from anon;
    revoke execute on function public.cuadre_libro(uuid, date) from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke execute on function public.centro_cuentas(uuid, text) from authenticated;
    grant execute on function public.cuadre_libro(uuid, date) to authenticated;
    grant execute on function public.accounting_rebuild(uuid, date, date) to authenticated;
  end if;
end $$;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0054', 'quitar_liquidacion_cif') on conflict (version) do nothing;
