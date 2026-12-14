-- 0055: prorrateo de descargos «Va a: Corridas» también a las corridas cerradas en el mes (Freddy, 2026-12-14).
--
-- Los CIF (1.177,55) se habían prorrateado a los centros 901–905 y ninguna cosecha los recogía: el diario de cosecha
-- sumaba solo los costos directos. Freddy eligió rehacer esos prorrateos directo a las corridas (un solo prorrateo,
-- el de descargos), pero las corridas ya estaban cerradas y «Va a: Corridas» solo aceptaba abiertas.
-- - Ahora reciben también las corridas de piscina cerradas desde el día 1 del mes del prorrateo (etapa 30). Con
--   hectáreas-día o días cuentan hasta su cierre.
-- - Al prorratear o anular, la corrida cerrada o con cosecha final se vuelve a valorar: el costo va a la cosecha
--   final si no está en el ERP; si ya está en el ERP, al ajuste de cierre (5.1.01.01.001).
-- Para llevar los CIF a las corridas: anular cada prorrateo a CIF en Costos › Prorrateo y prorratear de nuevo con
-- «Va a: Corridas» y una fecha del mes en que las corridas estuvieron en cultivo.
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0054. Se puede repetir.

create or replace function public.prorrateo_pesos(cid uuid, p jsonb)
returns table(cycle_id uuid, label text, weight numeric)
language plpgsql stable security definer set search_path = public as $$
declare d date := coalesce(nullif(p->>'date', '')::date, current_date);
        per date := public.cost_period(coalesce(nullif(p->>'date', '')::date, current_date));
        b text := coalesce(nullif(p->>'basis', ''), 'hectareas');
        st text := coalesce(nullif(p->>'stage', ''), '30');
        fid uuid := nullif(p->>'farm_id', '')::uuid;
        ids uuid[] := case when jsonb_typeof(p->'cycle_ids') = 'array' and jsonb_array_length(p->'cycle_ids') > 0
                           then array(select jsonb_array_elements_text(p->'cycle_ids')::uuid) end;
begin
  if not public.is_admin(cid) then raise exception 'Solo la administración puede prorratear' using errcode = '42501'; end if;
  return query
  select y.id, public.cost_pond_label(y.pond_id) || case when y.closed_at is not null then ' · cerrada ' || to_char(y.closed_at, 'DD/MM/YYYY') else '' end,
         case b
           when 'iguales' then 1::numeric
           when 'hectareas' then coalesce(po.hectares, 0)::numeric
           when 'hectareas_dia' then coalesce(po.hectares, 0)::numeric *
             greatest(public.alloc_last_day(y.id, y.closed_at, d) - greatest(per, coalesce(y.stocking_date, y.start_date)) + 1, 0)
           when 'dias' then greatest(public.alloc_last_day(y.id, y.closed_at, d) - greatest(per, coalesce(y.stocking_date, y.start_date)) + 1, 0)::numeric
           when 'kg_alimento' then (select coalesce(sum(fe.kg), 0) from public.feedings fe
                                     where fe.cycle_id = y.id and fe.voided_at is null and fe.date between per and d)
           when 'muestreos' then (select count(*)::numeric from public.samplings s
                                   where s.cycle_id = y.id and s.date between per and d)
         end
    from public.cycles y join public.ponds po on po.id = y.pond_id
   where y.company_id = cid and (y.closed_at is null or (y.closed_at >= per and st = '30' and coalesce(po.kind, 'piscina') <> 'precriadero'))
     and coalesce(y.start_date, y.stocking_date) <= d
     and (st = '10' or (y.stocking_date is not null and y.stocking_date <= d))
     and (fid is null or po.farm_id = fid)
     and (ids is null or y.id = any(ids))
   order by public.cost_pond_label(y.pond_id);
end $$;


create or replace function public.prorratear(cid uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare cy uuid; d date := coalesce(nullif(p->>'date', '')::date, current_date);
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
  -- Corridas cerradas o con cosecha final: el costo llega a la final (si no está en el ERP) o al ajuste de cierre.
  if not coalesce(cif, false) then
    foreach cy in array ids loop
      if exists (select 1 from public.cycles where id = cy and closed_at is not null)
         or exists (select 1 from public.harvests where cycle_id = cy and harvest_type = 'final' and voided_at is null) then
        perform public.corrida_revalorar(cy);
      end if;
    end loop;
  end if;
  return pid;
end $$;


create or replace function public.anular_prorrateo(pid uuid, reason text) returns void
language plpgsql security definer set search_path = public as $$
declare t public.prorrateos; cy uuid;
begin
  select * into t from public.prorrateos where id = pid for update;
  if not found or not public.is_admin(t.company_id) then raise exception 'No se encontró el prorrateo' using errcode = '42501'; end if;
  if t.status = 'anulado' then return; end if;
  if coalesce(trim(reason), '') = '' then raise exception 'Escribe el motivo de la anulación'; end if;
  if not public.cost_period_is_open(t.company_id, t.date) then
    raise exception 'El mes % está cerrado: no se puede anular', to_char(t.date, 'MM/YYYY') using errcode = 'P0001';
  end if;
  if exists (select 1 from public.accounting_entries where company_id = t.company_id and source = 'prorrateo' and source_id = pid and exported_at is not null) then
    raise exception 'El diario de este prorrateo ya se exportó al ERP: no se puede anular' using errcode = 'P0001';
  end if;
  delete from public.cost_movements where company_id = t.company_id and source_type = 'prorrateo' and source_id = pid;
  update public.prorrateo_fuentes set active = false where prorrateo_id = pid;
  update public.prorrateos set status = 'anulado', voided_at = now(), voided_by = auth.uid(), void_reason = trim(reason) where id = pid;
  perform public.accounting_build_prorrateo(pid);
  for cy in select distinct l.cycle_id from public.prorrateo_lineas l join public.cycles y on y.id = l.cycle_id
             where l.prorrateo_id = pid
               and (y.closed_at is not null or exists (select 1 from public.harvests h where h.cycle_id = y.id and h.harvest_type = 'final' and h.voided_at is null)) loop
    perform public.corrida_revalorar(cy);
  end loop;
end $$;


revoke all on function public.prorrateo_pesos(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.prorratear(uuid, jsonb), public.anular_prorrateo(uuid, text) from public, anon;
grant execute on function public.prorratear(uuid, jsonb), public.anular_prorrateo(uuid, text) to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0055', 'prorrateo_corridas_cerradas') on conflict (version) do nothing;
