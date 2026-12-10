-- 0047 · Prorrateo a costos indirectos (CIF) con base de reparto.
-- Antes (0046) los centros CIF elegidos recibían partes iguales. Ahora usan la misma «Base» que las corridas
-- (hectáreas, hectáreas-día, días de corrida, kg de alimento, muestreos o partes iguales), medida en la
-- camaronera dueña de cada centro (sus corridas abiertas, del mes hasta la fecha). Un centro CIF no tiene
-- piscinas propias: entre centros de una misma camaronera el reparto sale igual; entre camaroneras pesa la base.
-- Repetible.

-- Centros CIF candidatos y su peso según la base. p: {date, basis, farm_id, center_ids[]}.
create or replace function public.prorrateo_cif_centros(cid uuid, p jsonb)
returns table(center_id uuid, label text, path text, weight numeric)
language plpgsql stable security definer set search_path = public as $$
declare d date := coalesce(nullif(p->>'date', '')::date, current_date);
        b text := coalesce(nullif(p->>'basis', ''), 'iguales');
        fid uuid := nullif(p->>'farm_id', '')::uuid;
        fpath text;
        ids uuid[] := case when jsonb_typeof(p->'center_ids') = 'array' and jsonb_array_length(p->'center_ids') > 0
                           then array(select jsonb_array_elements_text(p->'center_ids')::uuid) end;
begin
  if not public.is_admin(cid) then raise exception 'Solo la administración puede prorratear' using errcode = '42501'; end if;
  if fid is not null then select c.path into fpath from public.cost_centers c where c.farm_id = fid; end if;
  return query
  with cc as (
    select c.id, c.name, coalesce(c.erp_code, c.path) as code, c.path,
           (select f.farm_id from public.cost_centers f
             where f.company_id = cid and f.farm_id is not null
               and f.path = split_part(c.path, '.', 1) || '.' || split_part(c.path, '.', 2) limit 1) as farm
      from public.cost_centers c
     where c.company_id = cid
       and c.path ~ '^[^.]+\.[0-9]+\.90[1-5](\.|$)'
       and split_part(c.path, '.', 2) <> '00'
       and not exists (select 1 from public.cost_centers h where h.parent_id = c.id)
       and (c.valid_to is null or c.valid_to >= d)
       and (fpath is null or c.path like fpath || '.%')
       and (ids is null or c.id = any(ids))
  ), w as (
    -- Base de cada camaronera: suma de la base de sus corridas abiertas (incluye las que están en preparación).
    select x.farm, case when b = 'iguales' then 1::numeric
                        else coalesce((select sum(pp.weight) from public.prorrateo_pesos(cid,
                               jsonb_build_object('date', d, 'basis', b, 'stage', '10', 'farm_id', x.farm)) pp), 0) end as wt
      from (select distinct cc.farm from cc where cc.farm is not null) x
  )
  select cc.id, cc.name, cc.code,
         case when b = 'iguales' then 1::numeric else coalesce(w.wt, 0) end
    from cc left join w on w.farm = cc.farm
   order by cc.path;
end $$;

-- Diario de un prorrateo (regla 0038 para corridas; CIF: cuenta del producto con el centro CIF).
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
  -- Contrapartida (debe) de las corridas: Cuentas contables › Prorrateo de descargos; por defecto 1.2.03.01.001.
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
    -- Debe de las corridas: la contrapartida con el centro de la etapa de cada corrida.
    select 1 as side, ca as acct, cn as nm, center, sum(amount) as amt,
           'Prorrateo · ' || string_agg(distinct item_name, ', ') as d
      from _pr where center_id is null group by center
    union all
    -- Debe de los CIF: la cuenta del producto con el centro CIF.
    select 1, debit_account, min(debit_name), center, sum(amount),
           'Prorrateo a CIF · ' || string_agg(distinct item_name, ', ')
      from _pr where center_id is not null group by debit_account, center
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

-- Prorratear. p: {date, line_ids[], destino, basis, farm_id, cycle_ids[], center_ids[], stage, note}. Devuelve el id.
create or replace function public.prorratear(cid uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare d date := coalesce(nullif(p->>'date', '')::date, current_date);
        cif boolean := p->>'destino' = 'cif';
        pid uuid; src record; ids uuid[]; ws numeric[]; amts numeric[]; i int; n int; el uuid; tot numeric := 0; st text := coalesce(nullif(p->>'stage', ''), '30');
begin
  if not public.is_admin(cid) then raise exception 'Solo la administración puede prorratear' using errcode = '42501'; end if;
  if d > current_date + 1 then raise exception 'La fecha no puede ser futura'; end if;
  if not public.cost_period_is_open(cid, d) then
    raise exception 'El mes % está cerrado: usa una fecha de un mes abierto', to_char(d, 'MM/YYYY') using errcode = 'P0001';
  end if;
  if cif then
    select array_agg(x.center_id order by x.path), array_agg(x.weight order by x.path) into ids, ws
      from public.prorrateo_cif_centros(cid, p) x where x.weight > 0;
  else
    select array_agg(x.cycle_id order by x.label), array_agg(x.weight order by x.label) into ids, ws
      from public.prorrateo_pesos(cid, p) x where x.weight > 0;
  end if;
  n := coalesce(array_length(ids, 1), 0);
  if n = 0 then
    if cif then raise exception 'Ninguno de los centros CIF elegidos tiene base mayor que cero: elige otros centros o cambia la base' using errcode = 'P0001'; end if;
    raise exception 'No hay corridas con base mayor que cero para repartir: cambia la base, la camaronera o las piscinas' using errcode = 'P0001';
  end if;
  if not exists (select 1 from jsonb_array_elements_text(coalesce(p->'line_ids', '[]'))) then raise exception 'Elige al menos un descargo por prorratear'; end if;
  el := (select id from public.cost_elements where company_id = cid and code = 'INSUM');
  if el is null then raise exception 'Falta el elemento de costo INSUM'; end if;

  insert into public.prorrateos(company_id, doc_number, date, farm_id, basis, stage, cycle_ids, center_ids, destino, note)
  values (cid, public.next_doc_number(cid, 'prorrateos'), d, nullif(p->>'farm_id', '')::uuid,
          coalesce(nullif(p->>'basis', ''), case when cif then 'iguales' else 'hectareas' end), st,
          case when not cif and jsonb_typeof(p->'cycle_ids') = 'array' and jsonb_array_length(p->'cycle_ids') > 0 then array(select jsonb_array_elements_text(p->'cycle_ids')::uuid) end,
          case when cif then ids end,
          case when cif then 'cif' else 'corridas' end,
          nullif(trim(p->>'note'), ''))
  returning id into pid;

  for src in select v.* from public.prorrateo_pendientes v
              where v.company_id = cid and v.issue_line_id in (select jsonb_array_elements_text(p->'line_ids')::uuid)
              order by v.date, v.doc_number
  loop
    insert into public.prorrateo_fuentes(prorrateo_id, company_id, issue_line_id, amount) values (pid, cid, src.issue_line_id, src.amount);
    amts := public.split_by_weight(src.amount, ws);
    for i in 1..n loop
      insert into public.prorrateo_lineas(prorrateo_id, company_id, issue_line_id, cycle_id, center_id, weight, amount)
      values (pid, cid, src.issue_line_id, case when cif then null else ids[i] end, case when cif then ids[i] end, ws[i], amts[i]);
      if amts[i] <> 0 then
        insert into public.cost_movements(company_id, cost_center_id, cost_element_id, date, amount, source_type, source_id, note)
        values (cid, case when cif then ids[i] else public.cost_stage(ids[i], st) end, el, d, amts[i], 'prorrateo', pid, 'Prorrateo de ' || src.item_name);
      end if;
    end loop;
    tot := tot + src.amount;
  end loop;
  if tot = 0 and not exists (select 1 from public.prorrateo_fuentes where prorrateo_id = pid) then
    raise exception 'Los descargos elegidos ya no están por prorratear (otro usuario los prorrateó o se anularon)';
  end if;
  update public.prorrateos set total = tot where id = pid;
  perform public.accounting_build_prorrateo(pid);
  return pid;
end $$;

revoke all on function public.prorrateo_cif_centros(uuid, jsonb), public.accounting_build_prorrateo(uuid) from public, anon, authenticated;
revoke all on function public.prorratear(uuid, jsonb) from public, anon;
grant execute on function public.prorratear(uuid, jsonb) to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0047', 'prorrateo_cif_base') on conflict (version) do nothing;
