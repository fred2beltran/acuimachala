-- 0046: prorrateo de descargos a los centros de costos indirectos (CIF) 1.NN.901–905 (Freddy, 2026-12-10).
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0045. No borra datos y se puede repetir.
--
-- En Costos › Prorrateo se elige a dónde va el descargo sin centro de costo:
--   - «corridas» (como hasta ahora): se reparte entre las corridas por la base elegida, a la etapa 10 o 30;
--   - «cif»: va a uno o varios centros indirectos de la camaronera (el último nivel, 1.NN.90X.0001.01),
--     en partes iguales si son varios.
-- Diario del destino CIF: Debe la cuenta débito del producto con el centro CIF / Haber la misma cuenta sin
-- centro (el descargo la había dejado sin centro). El destino «corridas» sigue con la regla de 0038.

alter table public.prorrateos add column if not exists destino text not null default 'corridas';
alter table public.prorrateos drop constraint if exists prorrateos_destino_check;
alter table public.prorrateos add constraint prorrateos_destino_check check (destino in ('corridas', 'cif'));
alter table public.prorrateos add column if not exists center_ids uuid[];

alter table public.prorrateo_lineas alter column cycle_id drop not null;
alter table public.prorrateo_lineas add column if not exists center_id uuid references public.cost_centers(id);
alter table public.prorrateo_lineas drop constraint if exists prorrateo_lineas_destino_check;
alter table public.prorrateo_lineas add constraint prorrateo_lineas_destino_check check (cycle_id is not null or center_id is not null);

-- Centros CIF que pueden recibir: último nivel de 1.NN.901–905, vigentes, de la camaronera elegida (o todas).
-- p: {date, farm_id, center_ids[]}. Peso 1 a cada uno (partes iguales).
create or replace function public.prorrateo_cif_centros(cid uuid, p jsonb)
returns table(center_id uuid, label text, path text, weight numeric)
language plpgsql stable security definer set search_path = public as $$
declare d date := coalesce(nullif(p->>'date', '')::date, current_date);
        fid uuid := nullif(p->>'farm_id', '')::uuid;
        fpath text;
        ids uuid[] := case when jsonb_typeof(p->'center_ids') = 'array' and jsonb_array_length(p->'center_ids') > 0
                           then array(select jsonb_array_elements_text(p->'center_ids')::uuid) end;
begin
  if not public.is_admin(cid) then raise exception 'Solo la administración puede prorratear' using errcode = '42501'; end if;
  if fid is not null then select c.path into fpath from public.cost_centers c where c.farm_id = fid; end if;
  return query
  select c.id, c.name, coalesce(c.erp_code, c.path), 1::numeric
    from public.cost_centers c
   where c.company_id = cid
     and c.path ~ '^[^.]+\.[0-9]+\.90[1-5](\.|$)'
     and split_part(c.path, '.', 2) <> '00'
     and not exists (select 1 from public.cost_centers h where h.parent_id = c.id)
     and (c.valid_to is null or c.valid_to >= d)
     and (fpath is null or c.path like fpath || '.%')
     and (ids is null or c.id = any(ids))
   order by c.path;
end $$;

-- Vista previa: reparto de lo elegido, sin grabar. Cada destino lleva «id» (corrida o centro).
create or replace function public.prorrateo_vista(cid uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare total numeric; w numeric; out jsonb;
begin
  select coalesce(sum(amount), 0) into total from public.prorrateo_pendientes
   where company_id = cid and issue_line_id in (select jsonb_array_elements_text(coalesce(p->'line_ids', '[]'))::uuid);
  if p->>'destino' = 'cif' then
    select coalesce(sum(x.weight), 0) into w from public.prorrateo_cif_centros(cid, p) x;
    select coalesce(jsonb_agg(jsonb_build_object('id', x.center_id, 'label', x.label, 'path', x.path, 'weight', x.weight,
             'pct', case when w > 0 then round(x.weight * 100 / w, 2) else 0 end,
             'amount', case when w > 0 then round(total * x.weight / w, 2) else 0 end) order by x.path), '[]')
      into out from public.prorrateo_cif_centros(cid, p) x;
  else
    select coalesce(sum(x.weight), 0) into w from public.prorrateo_pesos(cid, p) x where x.weight > 0;
    select coalesce(jsonb_agg(jsonb_build_object('id', x.cycle_id, 'cycle_id', x.cycle_id, 'label', x.label, 'weight', x.weight,
             'pct', case when w > 0 then round(x.weight * 100 / w, 2) else 0 end,
             'amount', case when w > 0 then round(total * x.weight / w, 2) else 0 end) order by x.label), '[]')
      into out from public.prorrateo_pesos(cid, p) x where x.weight > 0;
  end if;
  return jsonb_build_object('total', total, 'destinos', out);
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
    descr := 'Prorrateo ' || label || ' · a costos indirectos (CIF)'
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
    select array_agg(x.center_id order by x.path), array_agg(x.weight order by x.path) into ids, ws from public.prorrateo_cif_centros(cid, p) x;
  else
    select array_agg(x.cycle_id order by x.label), array_agg(x.weight order by x.label) into ids, ws
      from public.prorrateo_pesos(cid, p) x where x.weight > 0;
  end if;
  n := coalesce(array_length(ids, 1), 0);
  if n = 0 then
    if cif then raise exception 'Elige al menos un centro de costos indirectos (901 a 905)' using errcode = 'P0001'; end if;
    raise exception 'No hay corridas con base mayor que cero para repartir: cambia la base, la camaronera o las piscinas' using errcode = 'P0001';
  end if;
  if not exists (select 1 from jsonb_array_elements_text(coalesce(p->'line_ids', '[]'))) then raise exception 'Elige al menos un descargo por prorratear'; end if;
  el := (select id from public.cost_elements where company_id = cid and code = 'INSUM');
  if el is null then raise exception 'Falta el elemento de costo INSUM'; end if;

  insert into public.prorrateos(company_id, doc_number, date, farm_id, basis, stage, cycle_ids, center_ids, destino, note)
  values (cid, public.next_doc_number(cid, 'prorrateos'), d, nullif(p->>'farm_id', '')::uuid,
          case when cif then 'iguales' else coalesce(nullif(p->>'basis', ''), 'hectareas') end, st,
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

-- Recálculo del costo del ERP (0044): el costo de una línea CIF va a su centro.
create or replace function public.erp_cost_reprorate(pid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare t public.prorrateos; f record; amts numeric[]; ids uuid[]; i int; el uuid;
begin
  select * into t from public.prorrateos where id = pid;
  if not found or t.status <> 'aplicado' then return; end if;
  el := (select id from public.cost_elements where company_id = t.company_id and code = 'INSUM');
  for f in select s.id, s.issue_line_id, l.subtotal from public.prorrateo_fuentes s join public.feed_issue_lines l on l.id = s.issue_line_id
            where s.prorrateo_id = pid and s.active and s.amount is distinct from l.subtotal loop
    update public.prorrateo_fuentes set amount = f.subtotal where id = f.id;
    select array_agg(id order by coalesce(cycle_id, center_id)), array_agg(weight order by coalesce(cycle_id, center_id)) into ids, amts
      from public.prorrateo_lineas where prorrateo_id = pid and issue_line_id = f.issue_line_id;
    amts := public.split_by_weight(f.subtotal, amts);
    for i in 1..coalesce(array_length(ids, 1), 0) loop
      update public.prorrateo_lineas set amount = amts[i] where id = ids[i];
    end loop;
  end loop;
  delete from public.cost_movements where company_id = t.company_id and source_type = 'prorrateo' and source_id = pid;
  insert into public.cost_movements(company_id, cost_center_id, cost_element_id, date, amount, source_type, source_id, note)
  select t.company_id, coalesce(l.center_id, public.cost_stage(l.cycle_id, t.stage)), el, t.date, l.amount, 'prorrateo', pid, 'Prorrateo de ' || i2.item_name
    from public.prorrateo_lineas l join public.feed_issue_lines i2 on i2.id = l.issue_line_id
   where l.prorrateo_id = pid and l.amount <> 0;
  update public.prorrateos set total = coalesce((select sum(amount) from public.prorrateo_fuentes where prorrateo_id = pid and active), 0) where id = pid;
  perform public.accounting_build_prorrateo(pid);
end $$;

revoke all on function public.prorrateo_cif_centros(uuid, jsonb), public.accounting_build_prorrateo(uuid), public.erp_cost_reprorate(uuid) from public, anon, authenticated;
revoke all on function public.prorrateo_vista(uuid, jsonb), public.prorratear(uuid, jsonb) from public, anon;
grant execute on function public.prorrateo_vista(uuid, jsonb), public.prorratear(uuid, jsonb) to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0046', 'prorrateo_cif') on conflict (version) do nothing;
