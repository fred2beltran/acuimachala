-- 0038: regla contable del diario de prorrateo de descargos (Freddy, 2026-12-08).
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0037. No borra datos y se puede repetir.
--
-- En el descargo sin centro de costo, la cuenta débito del producto es transitoria (por ejemplo
-- 5.1.01.04.022 SUMINISTROS MATERIALES Y REPUESTOS). Al prorratear, esa misma cuenta pasa al haber (sin
-- centro) y la contrapartida es 1.2.03.01.001 ANIMALES VIVOS EN CRECIMIENTO en el debe, con el centro de la
-- etapa de cada corrida. Ejemplo modelo:
--   1.2.03.01.001 ANIMALES VIVOS EN CRECIMIENTO   1.12.001.2611.30   294,39
--   1.2.03.01.001 ANIMALES VIVOS EN CRECIMIENTO   1.12.002.2611.30   220,78
--   1.2.03.01.001 ANIMALES VIVOS EN CRECIMIENTO   1.12.004.2611.30   269,85
--   5.1.01.04.022 SUMINISTROS MATERIALES Y REPUESTOS                           785,02
-- La contrapartida se puede cambiar en Cuentas contables › Prorrateo de descargos.

alter table public.inventory_settings add column if not exists prorrateo_account      text default '1.2.03.01.001';
alter table public.inventory_settings add column if not exists prorrateo_account_name text default 'ANIMALES VIVOS EN CRECIMIENTO';
update public.inventory_settings set
  prorrateo_account = coalesce(prorrateo_account, '1.2.03.01.001'),
  prorrateo_account_name = coalesce(prorrateo_account_name, 'ANIMALES VIVOS EN CRECIMIENTO')
 where prorrateo_account is null;

create or replace function public.accounting_build_prorrateo(pid uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare t public.prorrateos; eid uuid; ex timestamptz; td numeric; tc numeric; miss text; label text; descr text; ca text; cn text;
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
  descr := 'Prorrateo ' || label || ' · ' || case t.basis when 'hectareas' then 'por hectáreas' when 'hectareas_dia' then 'por hectáreas-día'
             when 'dias' then 'por días de corrida' when 'kg_alimento' then 'por kg de alimento' when 'muestreos' then 'por muestreos'
             else 'en partes iguales' end
           || ' · ' || coalesce((select name from public.farms where id = t.farm_id), 'todas las camaroneras')
           || ' · ' || (select count(distinct cycle_id) from public.prorrateo_lineas where prorrateo_id = pid) || ' corridas'
           || coalesce(' · ' || nullif(trim(t.note), ''), '');
  if eid is null then
    insert into public.accounting_entries(company_id, source, source_id, date, doc, description)
      values (t.company_id, 'prorrateo', pid, t.date, label, descr) returning id into eid;
  else
    update public.accounting_entries set date = t.date, doc = label, description = descr, updated_at = now() where id = eid;
    delete from public.accounting_entry_lines where entry_id = eid;
  end if;
  -- Contrapartida (debe): Cuentas contables › Prorrateo de descargos; por defecto 1.2.03.01.001.
  select nullif(trim(prorrateo_account), ''), prorrateo_account_name into ca, cn from public.inventory_settings where company_id = t.company_id;
  if ca is null then ca := '1.2.03.01.001'; cn := coalesce(cn, 'ANIMALES VIVOS EN CRECIMIENTO'); end if;
  drop table if exists _pr;
  create temp table _pr on commit drop as
    select l.amount, l.cycle_id, i.item_name, a.debit_account, a.debit_name
      from public.prorrateo_lineas l
      join public.feed_issue_lines i on i.id = l.issue_line_id
      left join lateral public.product_account_for(t.company_id, i.item_code, 'descargo') a on true
     where l.prorrateo_id = pid and l.amount <> 0;
  insert into public.accounting_entry_lines(entry_id, company_id, line_no, account_code, account_name, cost_center_code, debit, credit, description)
  select eid, t.company_id, row_number() over (order by side, acct nulls last, center nulls last), acct, nm, center,
         case when side = 1 then amt else 0 end, case when side = 2 then amt else 0 end, d
  from (
    -- Debe: la contrapartida con el centro de la etapa de cada corrida.
    select 1 as side, ca as acct, cn as nm, public.stage_center_code(cycle_id, t.stage) as center, sum(amount) as amt,
           'Prorrateo · ' || string_agg(distinct item_name, ', ') as d
      from _pr group by cycle_id
    union all
    -- Haber: la cuenta transitoria del producto (su cuenta débito del descargo), sin centro.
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

-- Los diarios de prorrateo que aún no se exportaron se vuelven a armar con la regla.
do $$ declare r record; begin
  for r in select id from public.prorrateos loop perform public.accounting_build_prorrateo(r.id); end loop;
end $$;

revoke all on function public.accounting_build_prorrateo(uuid) from public, anon, authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0038', 'prorrateo_contrapartida') on conflict (version) do nothing;
