-- 0056: todo costo de la corrida entra al activo biológico (Freddy, 2026-12-14).
--
-- Regla de Freddy: los costos directos e indirectos de la corrida son activo biológico (NIC 41 al costo) y al cosechar
-- pasan a inventario de camarón; el diario de consumo correcto es «sale inventario e ingresa al activo biológico»:
--   Debe 1.2.03.01.001 ANIMALES VIVOS EN CRECIMIENTO (centro de la corrida) / Haber inventario de bodega.
-- Hasta ahora el debe de un descargo a piscina era la cuenta débito del producto: los insumos (cal, etc.) quedaban en
-- 5.1.01.04.022 con el centro de la corrida y la cosecha los liquidaba de esa cuenta (0052).
-- - Descargo con piscina y siembra: el debe es siempre la cuenta de animales vivos (Ajustes de cosecha,
--   1.2.03.01.001 por defecto), para cualquier producto. El haber sigue siendo la cuenta de inventario del producto.
-- - Descargo sin piscina (Prorratea): sin cambio, cuenta débito del producto sin centro; el prorrateo la pasa a
--   1.2.03.01.001 de cada corrida (0038).
-- - Se rearman los diarios no exportados de descargos y siembras, y luego los de cosechas y ajustes de corrida
--   (que acreditan por las cuentas de origen, 0052: ahora todo sale de 1.2.03.01.001). Los exportados no se tocan.
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0055. Se puede repetir.

-- Una línea puede traer su propia cuenta débito (debit_account, debit_name); si no, la del producto.
create or replace function public.accounting_write_entry(cid uuid, src text, sid uuid, d date, p_doc text, p_desc text,
                                                       mov text, lns jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare eid uuid; ex timestamptz; miss text; td numeric; tc numeric;
begin
  select id, exported_at into eid, ex from public.accounting_entries where company_id = cid and source = src and source_id = sid;
  if ex is not null then return eid; end if;
  if eid is null then
    insert into public.accounting_entries(company_id, source, source_id, date, doc, description)
      values (cid, src, sid, d, p_doc, p_desc) returning id into eid;
  else
    update public.accounting_entries set date = d, doc = p_doc, description = p_desc, updated_at = now() where id = eid;
    delete from public.accounting_entry_lines where entry_id = eid;
  end if;

  drop table if exists _ae;
  create temp table _ae on commit drop as
    select l.product_code, l.center, round(l.amount, 2) as amount, l.description,
           coalesce(nullif(trim(l.debit_account), ''), a.debit_account) as debit_account,
           case when nullif(trim(l.debit_account), '') is not null then l.debit_name else a.debit_name end as debit_name,
           a.credit_account, a.credit_name
      from jsonb_to_recordset(lns) as l(product_code text, center text, amount numeric, description text, debit_account text, debit_name text)
      left join lateral public.product_account_for(cid, l.product_code, mov) a on true
     where round(coalesce(l.amount, 0), 2) <> 0;

  insert into public.accounting_entry_lines(entry_id, company_id, line_no, account_code, account_name, cost_center_code, debit, credit, description)
  select eid, cid, row_number() over (order by side, account_code nulls last, center nulls last), account_code, account_name, center,
         case when side = 1 then amount else 0 end, case when side = 2 then amount else 0 end, description
  from (
    select 1 as side, debit_account as account_code, min(debit_name) as account_name, center, sum(amount) as amount,
           string_agg(distinct description, ' · ') as description
      from _ae group by debit_account, center
    union all
    select 2, credit_account, min(credit_name), null, sum(amount), p_desc
      from _ae group by credit_account
  ) x where amount <> 0;

  select string_agg(distinct product_code, ', ') into miss from _ae where debit_account is null or credit_account is null;
  select coalesce(sum(debit), 0), coalesce(sum(credit), 0) into td, tc from public.accounting_entry_lines where entry_id = eid;
  update public.accounting_entries set
    total_debit = td, total_credit = tc,
    missing = case when miss is not null then 'Sin cuentas contables: ' || miss
                   when td = 0 then 'Sin valor' end,
    status = case when miss is null and td > 0 and td = tc then 'listo' else 'incompleto' end
  where id = eid;
  return eid;
end $$;


create or replace function public.accounting_build_descargo(p_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare h public.feed_issues; lns jsonb; ha record;
begin
  select * into h from public.feed_issues where id = p_id;
  if not found then return null; end if;
  if h.status = 'anulado' then
    update public.accounting_entries set status = 'anulado', updated_at = now()
     where company_id = h.company_id and source = 'descargo' and source_id = p_id and exported_at is null;
    return null;
  end if;
  if h.status not in ('confirmado', 'contabilizado') then return null; end if;
  select * into ha from public.harvest_accounts(h.company_id);
  select coalesce(jsonb_agg(jsonb_build_object(
           'product_code', l.item_code,
           'center', case when l.cycle_id is not null then public.stage_center_code(l.cycle_id, l.phase_code) end,
           'amount', l.subtotal,
           -- A una piscina: sale de bodega y entra al activo biológico (todo producto, también insumos).
           'debit_account', case when l.cycle_id is not null then ha.animals end,
           'debit_name', case when l.cycle_id is not null then ha.animals_name end,
           'description', case when l.cycle_id is null then 'Prorratea · ' || l.item_name else coalesce(f.name || ' ', '') || p.name end)), '[]')
    into lns
    from public.feed_issue_lines l
    left join public.cycles c on c.id = l.cycle_id
    left join public.ponds p on p.id = c.pond_id
    left join public.farms f on f.id = p.farm_id
   where l.issue_id = p_id;
  return public.accounting_write_entry(h.company_id, 'descargo', p_id, h.date, public.feed_issue_label(h.doc_number),
    'Descargo ' || public.feed_issue_label(h.doc_number) || coalesce(' · ' || nullif(trim(h.reference), ''), ''), 'descargo', lns);
end $$;


create or replace function public.accounting_build_siembra(cyid uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare c record; label text; ha record;
begin
  select cy.*, p.name as pond_name, f.name as farm_name into c
    from public.cycles cy join public.ponds p on p.id = cy.pond_id left join public.farms f on f.id = p.farm_id
   where cy.id = cyid;
  if not found or c.larvae_item_code is null then return null; end if;
  select * into ha from public.harvest_accounts(c.company_id);
  label := coalesce(c.farm_name || ' ', '') || c.pond_name;
  return public.accounting_write_entry(c.company_id, 'siembra', cyid, c.stocking_date, 'Siembra ' || c.pond_name,
    'Siembra ' || label || coalesce(' · ' || c.larvae_item_name, ''), 'siembra',
    jsonb_build_array(jsonb_build_object('product_code', c.larvae_item_code, 'center', public.stage_center_code(cyid, '20'),
                                         'amount', c.larvae_cost, 'description', 'Siembra ' || label,
                                         'debit_account', ha.animals, 'debit_name', ha.animals_name)));
end $$;


revoke all on function public.accounting_write_entry(uuid, text, uuid, date, text, text, text, jsonb),
  public.accounting_build_descargo(uuid), public.accounting_build_siembra(uuid) from public, anon, authenticated;

-- Rearma los diarios no exportados: primero los de costos, al final cosechas y ajustes.
do $$ declare r record; begin
  for r in select id from public.feed_issues where status in ('confirmado', 'contabilizado') order by date, doc_number loop
    perform public.accounting_build_descargo(r.id);
  end loop;
  for r in select id from public.cycles where larvae_item_code is not null and stocking_date is not null loop
    perform public.accounting_build_siembra(r.id);
  end loop;
  for r in select id from public.harvests where not legacy or voided_at is not null order by date, created_at, id loop
    perform public.accounting_build_harvest(r.id);
  end loop;
  for r in select id from public.corrida_ajustes order by date, created_at, id loop
    perform public.accounting_build_ajuste(r.id);
  end loop;
end $$;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0056', 'activo_biologico') on conflict (version) do nothing;
