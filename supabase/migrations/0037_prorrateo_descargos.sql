-- 0037: prorrateo de los descargos sin centro de costo (Costos › Prorrateo).
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0036. No borra datos y se puede repetir.
--
-- Las líneas de descargo sin piscina (productos con «Prorratea», 0036) quedan «por prorratear». La
-- administración elige cuáles, la camaronera (o todas), las piscinas, la base (hectáreas, hectáreas-día,
-- días, kg de alimento, muestreos o partes iguales) y la etapa (30 Engorde o 10 Preparación), y la app:
--   - reparte el valor de cada línea entre las corridas, al centavo (la última lleva la diferencia);
--   - carga el costo en la etapa de cada corrida (elemento INSUM, origen «prorrateo»);
--   - arma un diario de tipo Prorrateo: Debe cuenta débito del producto con el centro de cada etapa /
--     Haber la misma cuenta sin centro (el descargo la había dejado sin centro).
-- Anular: solo administración, con el mes abierto y el diario sin exportar. Un descargo con líneas ya
-- prorrateadas no se anula hasta anular el prorrateo.

create table if not exists public.prorrateos (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies(id) on delete cascade,
  doc_number  int not null,
  date        date not null,
  farm_id     uuid references public.farms(id),
  basis       text not null check (basis in ('hectareas', 'hectareas_dia', 'dias', 'kg_alimento', 'muestreos', 'iguales')),
  stage       text not null default '30' check (stage in ('10', '30')),
  cycle_ids   uuid[],
  note        text,
  total       numeric(14,2) not null default 0,
  status      text not null default 'aplicado' check (status in ('aplicado', 'anulado')),
  created_at  timestamptz not null default now(),
  created_by  uuid references auth.users(id) on delete set null default auth.uid(),
  voided_at   timestamptz,
  voided_by   uuid references auth.users(id) on delete set null,
  void_reason text
);
create index if not exists prorrateos_company on public.prorrateos(company_id, date desc);

-- Qué descargos entran (una línea de descargo solo puede estar en un prorrateo vigente).
create table if not exists public.prorrateo_fuentes (
  id            uuid primary key default gen_random_uuid(),
  prorrateo_id  uuid not null references public.prorrateos(id) on delete cascade,
  company_id    uuid not null references public.companies(id) on delete cascade,
  issue_line_id uuid not null references public.feed_issue_lines(id),
  amount        numeric(14,2) not null,
  active        boolean not null default true
);
create unique index if not exists prorrateo_fuentes_vigente on public.prorrateo_fuentes(issue_line_id) where active;

-- Reparto: cada línea de descargo por cada corrida.
create table if not exists public.prorrateo_lineas (
  id            uuid primary key default gen_random_uuid(),
  prorrateo_id  uuid not null references public.prorrateos(id) on delete cascade,
  company_id    uuid not null references public.companies(id) on delete cascade,
  issue_line_id uuid not null references public.feed_issue_lines(id),
  cycle_id      uuid not null references public.cycles(id),
  weight        numeric not null,
  amount        numeric(14,2) not null
);
create index if not exists prorrateo_lineas_doc on public.prorrateo_lineas(prorrateo_id);

alter table public.prorrateos        enable row level security;
alter table public.prorrateo_fuentes enable row level security;
alter table public.prorrateo_lineas  enable row level security;
drop policy if exists prorrateos_select on public.prorrateos;
drop policy if exists prorrateo_fuentes_select on public.prorrateo_fuentes;
drop policy if exists prorrateo_lineas_select on public.prorrateo_lineas;
create policy prorrateos_select        on public.prorrateos        for select using (public.is_admin(company_id));
create policy prorrateo_fuentes_select on public.prorrateo_fuentes for select using (public.is_admin(company_id));
create policy prorrateo_lineas_select  on public.prorrateo_lineas  for select using (public.is_admin(company_id));
grant select on public.prorrateos, public.prorrateo_fuentes, public.prorrateo_lineas to authenticated;

alter table public.cost_movements drop constraint if exists cost_movements_source_type_check;
alter table public.cost_movements add constraint cost_movements_source_type_check
  check (source_type in ('feeding', 'stocking', 'expense', 'manual', 'allocation', 'traspaso', 'insumo', 'transferencia', 'prorrateo'));
alter table public.accounting_entries drop constraint if exists accounting_entries_source_check;
alter table public.accounting_entries add constraint accounting_entries_source_check
  check (source in ('descargo', 'siembra', 'cosecha', 'transferencia', 'prorrateo'));

-- Líneas de descargo por prorratear: confirmadas, sin piscina y fuera de un prorrateo vigente.
create or replace view public.prorrateo_pendientes with (security_invoker = true) as
  select l.id as issue_line_id, l.company_id, h.id as issue_id, h.doc_number, h.date, h.farm_id, f.name as farm_name,
         l.item_code, l.item_name, l.qty, l.unit_name, l.subtotal as amount
    from public.feed_issue_lines l
    join public.feed_issues h on h.id = l.issue_id
    left join public.farms f on f.id = h.farm_id
   where l.cycle_id is null and h.status in ('confirmado', 'contabilizado')
     and not exists (select 1 from public.prorrateo_fuentes s where s.issue_line_id = l.id and s.active);
grant select on public.prorrateo_pendientes to authenticated;

-- Pesos de cada corrida según la base. p: {date, basis, farm_id, cycle_ids[], stage}.
-- Corridas abiertas el día del prorrateo (iniciadas, sin cerrar); con etapa 30, solo las sembradas.
-- Hectáreas-día, días, kg y muestreos cuentan el mes del prorrateo hasta esa fecha.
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
  select y.id, public.cost_pond_label(y.pond_id),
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
   where y.company_id = cid and y.closed_at is null
     and coalesce(y.start_date, y.stocking_date) <= d
     and (st = '10' or (y.stocking_date is not null and y.stocking_date <= d))
     and (fid is null or po.farm_id = fid)
     and (ids is null or y.id = any(ids))
   order by public.cost_pond_label(y.pond_id);
end $$;

-- Vista previa: reparto de lo elegido, sin grabar.
create or replace function public.prorrateo_vista(cid uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare total numeric; w numeric; out jsonb;
begin
  select coalesce(sum(amount), 0) into total from public.prorrateo_pendientes
   where company_id = cid and issue_line_id in (select jsonb_array_elements_text(coalesce(p->'line_ids', '[]'))::uuid);
  select coalesce(sum(x.weight), 0) into w from public.prorrateo_pesos(cid, p) x where x.weight > 0;
  select coalesce(jsonb_agg(jsonb_build_object('cycle_id', x.cycle_id, 'label', x.label, 'weight', x.weight,
           'pct', case when w > 0 then round(x.weight * 100 / w, 2) else 0 end,
           'amount', case when w > 0 then round(total * x.weight / w, 2) else 0 end) order by x.label), '[]')
    into out from public.prorrateo_pesos(cid, p) x where x.weight > 0;
  return jsonb_build_object('total', total, 'destinos', out);
end $$;

-- Diario de un prorrateo.
create or replace function public.accounting_build_prorrateo(pid uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare t public.prorrateos; eid uuid; ex timestamptz; td numeric; tc numeric; miss text; label text; descr text;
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
    select 1 as side, debit_account as acct, min(debit_name) as nm, public.stage_center_code(cycle_id, t.stage) as center, sum(amount) as amt,
           'Prorrateo · ' || string_agg(distinct item_name, ', ') as d
      from _pr group by debit_account, cycle_id
    union all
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

-- Prorratear. p: {date, line_ids[], basis, farm_id, cycle_ids[], stage, note}. Devuelve el id.
create or replace function public.prorratear(cid uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare d date := coalesce(nullif(p->>'date', '')::date, current_date);
        pid uuid; src record; ids uuid[]; ws numeric[]; amts numeric[]; i int; n int; el uuid; tot numeric := 0; st text := coalesce(nullif(p->>'stage', ''), '30');
begin
  if not public.is_admin(cid) then raise exception 'Solo la administración puede prorratear' using errcode = '42501'; end if;
  if d > current_date + 1 then raise exception 'La fecha no puede ser futura'; end if;
  if not public.cost_period_is_open(cid, d) then
    raise exception 'El mes % está cerrado: usa una fecha de un mes abierto', to_char(d, 'MM/YYYY') using errcode = 'P0001';
  end if;
  select array_agg(x.cycle_id order by x.label), array_agg(x.weight order by x.label) into ids, ws
    from public.prorrateo_pesos(cid, p) x where x.weight > 0;
  n := coalesce(array_length(ids, 1), 0);
  if n = 0 then raise exception 'No hay corridas con base mayor que cero para repartir: cambia la base, la camaronera o las piscinas' using errcode = 'P0001'; end if;
  if not exists (select 1 from jsonb_array_elements_text(coalesce(p->'line_ids', '[]'))) then raise exception 'Elige al menos un descargo por prorratear'; end if;
  el := (select id from public.cost_elements where company_id = cid and code = 'INSUM');
  if el is null then raise exception 'Falta el elemento de costo INSUM'; end if;

  insert into public.prorrateos(company_id, doc_number, date, farm_id, basis, stage, cycle_ids, note)
  values (cid, public.next_doc_number(cid, 'prorrateos'), d, nullif(p->>'farm_id', '')::uuid, coalesce(nullif(p->>'basis', ''), 'hectareas'), st,
          case when jsonb_typeof(p->'cycle_ids') = 'array' and jsonb_array_length(p->'cycle_ids') > 0 then array(select jsonb_array_elements_text(p->'cycle_ids')::uuid) end,
          nullif(trim(p->>'note'), ''))
  returning id into pid;

  for src in select v.* from public.prorrateo_pendientes v
              where v.company_id = cid and v.issue_line_id in (select jsonb_array_elements_text(p->'line_ids')::uuid)
              order by v.date, v.doc_number
  loop
    insert into public.prorrateo_fuentes(prorrateo_id, company_id, issue_line_id, amount) values (pid, cid, src.issue_line_id, src.amount);
    amts := public.split_by_weight(src.amount, ws);
    for i in 1..n loop
      insert into public.prorrateo_lineas(prorrateo_id, company_id, issue_line_id, cycle_id, weight, amount)
      values (pid, cid, src.issue_line_id, ids[i], ws[i], amts[i]);
      if amts[i] <> 0 then
        insert into public.cost_movements(company_id, cost_center_id, cost_element_id, date, amount, source_type, source_id, note)
        values (cid, public.cost_stage(ids[i], st), el, d, amts[i], 'prorrateo', pid, 'Prorrateo de ' || src.item_name);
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

create or replace function public.anular_prorrateo(pid uuid, reason text) returns void
language plpgsql security definer set search_path = public as $$
declare t public.prorrateos;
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
end $$;

-- Un descargo con líneas prorrateadas no se anula hasta anular el prorrateo.
create or replace function public.feed_issue_prorrateo_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if new.status = 'anulado' and old.status is distinct from 'anulado' then
    select r.doc_number into n from public.prorrateo_fuentes s join public.prorrateos r on r.id = s.prorrateo_id
      join public.feed_issue_lines l on l.id = s.issue_line_id
     where l.issue_id = new.id and s.active limit 1;
    if found then
      raise exception 'Este descargo ya se prorrateó (PRO-%): anula primero el prorrateo en Costos › Prorrateo', lpad(n::text, 6, '0') using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists feed_issue_prorrateo_guard on public.feed_issues;
create trigger feed_issue_prorrateo_guard before update of status on public.feed_issues
  for each row execute function public.feed_issue_prorrateo_guard();

-- «Actualizar diarios» también arma los de prorrateo.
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
  for r in select distinct cycle_id from public.harvests where company_id = cid and date between d1 and d2 loop
    n := n + public.accounting_build_cosecha(r.cycle_id);
  end loop;
  for r in select id from public.bio_transfers where company_id = cid and date between d1 and d2 order by date, doc_number loop
    perform public.accounting_build_transfer(r.id); n := n + 1;
  end loop;
  for r in select id from public.prorrateos where company_id = cid and date between d1 and d2 order by date, doc_number loop
    perform public.accounting_build_prorrateo(r.id); n := n + 1;
  end loop;
  return n;
end $$;

revoke all on function public.prorrateo_pesos(uuid, jsonb), public.accounting_build_prorrateo(uuid), public.feed_issue_prorrateo_guard() from public, anon, authenticated;
revoke all on function public.prorrateo_vista(uuid, jsonb), public.prorratear(uuid, jsonb), public.anular_prorrateo(uuid, text) from public, anon;
grant execute on function public.prorrateo_vista(uuid, jsonb), public.prorratear(uuid, jsonb), public.anular_prorrateo(uuid, text) to authenticated;
grant execute on function public.accounting_rebuild(uuid, date, date) to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0037', 'prorrateo_descargos') on conflict (version) do nothing;
