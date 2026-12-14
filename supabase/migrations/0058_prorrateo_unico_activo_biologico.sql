-- 0058: proceso único de prorrateo al activo biológico (Costos Directos a piscinas o CIF a centros 901–905).
--
-- Regla contable unificada:
-- - El proceso de prorrateo es uno solo, con dos destinos con centros de costo definidos:
--   1) Piscinas / Corridas (Costos Directos)
--   2) Centros CIF 901–905 (Costos Indirectos)
-- - En ambos casos el diario contable debita al Activo Biológico (1.2.03.01.001 por defecto, configurado en
--   inventory_settings.prorrateo_account) con el centro de costo destino, contra el haber de la cuenta de
--   costo o gasto registrada en el descargo de bodega emitido sin centro de costo (sin centro).
-- - Al cosechar, solo se bloquea si existen descargos pendientes de prorratear hasta la fecha de la cosecha
--   (independientemente de si luego van a CD o CIF); no se bloquea por saldo en centros CIF 901–905.
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0057. Se puede repetir.

create or replace function public.accounting_build_prorrateo(pid uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare t public.prorrateos; eid uuid; ex timestamptz; td numeric; tc numeric; miss text; label text; descr text; ca text; cn text; n int;
begin
  select * into t from public.prorrateos where id = pid;
  if not found then return null; end if;
  select id, exported_at into eid, ex from public.accounting_entries where company_id = t.company_id and source = 'prorrateo' and source_id = pid;
  if ex is not null then return eid; end if;
  if t.status = 'anulado' then
    update public.accounting_entries set status = 'anulado', updated_at = now() where id = eid;
    return eid;
  end if;
  label := 'PRO-' || lpad(t.doc_number::text, 6, '0');
  if t.destino = 'cif' then
    select count(distinct center_id) into n from public.prorrateo_lineas where prorrateo_id = pid;
    descr := 'Prorrateo ' || label || ' · a costos indirectos (CIF) · ' || case t.basis when 'hectareas' then 'por hectáreas' when 'hectareas_dia' then 'por hectáreas-día'
               when 'dias' then 'por días de corrida' when 'kg_alimento' then 'por kg de alimento' when 'muestreos' then 'por muestreos'
               else 'en partes iguales' end
             || ' · ' || coalesce((select name from public.farms where id = t.farm_id), 'todas las camaroneras')
             || ' · ' || n || case when n = 1 then ' centro' else ' centros' end;
  else
    descr := 'Prorrateo ' || label || ' · ' || case t.basis when 'hectareas' then 'por hectáreas' when 'hectareas_dia' then 'por hectáreas-día'
               when 'dias' then 'por días de corrida' when 'kg_alimento' then 'por kg de alimento' when 'muestreos' then 'por muestreos'
               else 'en partes iguales' end
             || ' · ' || coalesce((select name from public.farms where id = t.farm_id), 'todas las camaroneras')
             || ' · ' || (select count(distinct cycle_id) from public.prorrateo_lineas where prorrateo_id = pid) || ' corridas';
  end if;
  descr := descr || coalesce(' · ' || nullif(trim(t.note), ''), '');
  if eid is null then
    insert into public.accounting_entries(company_id, source, source_id, date, doc, description)
      values (t.company_id, 'prorrateo', pid, t.date, label, descr) returning id into eid;
  else
    update public.accounting_entries set date = t.date, doc = label, description = descr, updated_at = now() where id = eid;
    delete from public.accounting_entry_lines where entry_id = eid;
  end if;

  -- Cuenta de Activo Biológico al débito (por defecto 1.2.03.01.001 ANIMALES VIVOS EN CRECIMIENTO).
  select nullif(trim(prorrateo_account), ''), prorrateo_account_name into ca, cn from public.inventory_settings where company_id = t.company_id;
  if ca is null then ca := '1.2.03.01.001'; cn := coalesce(cn, 'ANIMALES VIVOS EN CRECIMIENTO'); end if;

  drop table if exists _pr;
  create temp table _pr on commit drop as
    select l.amount, l.cycle_id, l.center_id, i.item_name, a.debit_account, a.debit_name,
           case when l.center_id is not null then (select coalesce(c.erp_code, c.path) from public.cost_centers c where c.id = l.center_id)
                else public.stage_center_code(l.cycle_id, t.stage) end as center
      from public.prorrateo_lineas l
      join public.feed_issue_lines i on i.id = l.issue_line_id
      left join lateral public.product_account_for(t.company_id, i.item_code, 'descargo') a on true
     where l.prorrateo_id = pid and l.amount <> 0;

  insert into public.accounting_entry_lines(entry_id, company_id, line_no, account_code, account_name, cost_center_code, debit, credit, description)
  select eid, t.company_id, row_number() over (order by side, acct nulls last, center nulls last), acct, nm, center,
         case when side = 1 then amt else 0 end, case when side = 2 then amt else 0 end, d
  from (
    -- Debe: Activo Biológico con el centro destino (etapa de corrida en Costos Directos o centro 901–905 en CIF).
    select 1 as side, ca as acct, cn as nm, center, sum(amount) as amt,
           case when t.destino = 'cif' then 'Prorrateo a CIF · ' else 'Prorrateo · ' end || string_agg(distinct item_name, ', ') as d
      from _pr group by center
    union all
    -- Haber: cuenta de costo o gasto registrada en el descargo de bodega emitido sin centro de costo.
    select 2, debit_account, min(debit_name), null, sum(amount), descr from _pr group by debit_account
  ) x where amt <> 0;

  select string_agg(distinct item_name, ', ') into miss from _pr where debit_account is null;
  select coalesce(sum(debit), 0), coalesce(sum(credit), 0) into td, tc from public.accounting_entry_lines where entry_id = eid;
  update public.accounting_entries set total_debit = td, total_credit = tc,
    missing = case when miss is not null then 'Sin cuentas contables: ' || miss when td = 0 then 'Sin valor' end,
    status = case when miss is null and td > 0 and td = tc then 'listo' else 'incompleto' end, updated_at = now()
  where id = eid;
  return eid;
end $$;

-- Validación al cosechar: no debe existir ningún descargo pendiente de prorratear hasta la fecha de la cosecha
-- (independientemente de si luego se prorratea a Costos Directos o a CIF).
create or replace function public.harvest_cif_pendiente(cyid uuid, d date) returns text
language plpgsql stable security definer set search_path = public as $$
declare cid uuid; fid uuid; pend numeric; n int;
begin
  select y.company_id, p.farm_id into cid, fid from public.cycles y join public.ponds p on p.id = y.pond_id where y.id = cyid;
  if fid is null then return null; end if;
  select coalesce(sum(v.amount), 0), count(*) into pend, n from public.prorrateo_pendientes v
   where v.company_id = cid and v.date <= d and (v.farm_id = fid or v.farm_id is null);
  if n > 0 then
    return format('Antes de cosechar prorratea los descargos sin centro de costo de esta camaronera (%s por USD %s) en Costos › Prorrateo',
                  n, to_char(pend, 'FM999G999G990D00'));
  end if;
  return null;
end $$;

revoke all on function public.accounting_build_prorrateo(uuid) from public, anon, authenticated;
revoke all on function public.harvest_cif_pendiente(uuid, date) from public, anon;
grant execute on function public.harvest_cif_pendiente(uuid, date) to authenticated;

-- Rearmar diarios no exportados de prorrateos con la regla unificada.
do $$ declare r record; begin
  for r in select id from public.prorrateos order by date, doc_number loop
    perform public.accounting_build_prorrateo(r.id);
  end loop;
end $$;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0058', 'prorrateo_unico_activo_biologico') on conflict (version) do nothing;
