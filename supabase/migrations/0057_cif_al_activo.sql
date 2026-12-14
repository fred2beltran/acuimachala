-- 0057: pasar los CIF al activo biológico cuando el usuario lo pida, y validar al cosechar (Freddy, 2026-12-14).
--
-- Freddy: los CIF se registran en los centros 901–905 con el prorrateo de descargos (único reparto entre centros); de
-- ahí «se pasan cuando el usuario requiera hacerlo», y al cosechar se debe verificar que todo esté prorrateado.
-- - Costos › Prorrateo › «Pasar CIF al activo biológico» (documento CIF-000001): camaronera, fecha y base
--   (hectáreas-día del mes por defecto). El saldo de 901–905 a esa fecha pasa a la etapa 30 de las corridas de piscina
--   en cultivo en el mes. Diario: Debe 1.2.03.01.001 (centro de cada corrida) / Haber la cuenta por la que entró el
--   costo al centro CIF, con ese centro. Corrida cerrada o con final: la final lo recoge si no está en el ERP; si ya
--   está, va al ajuste de cierre. Se anula con el mes abierto y el diario sin exportar.
-- - Cosecha: no se registra si su camaronera tiene, hasta la fecha de la cosecha, descargos sin prorratear o saldo en
--   los centros 901–905 (harvest_cif_pendiente).
-- Reusa las tablas y funciones de 0053 (quitadas en 0054). Se ejecuta una vez en el editor SQL de Supabase, después de
-- 0056. Se puede repetir.

create table if not exists public.liquidaciones_cif (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies(id) on delete cascade,
  doc_number  int not null,
  date        date not null,
  farm_id     uuid not null references public.farms(id),
  basis       text not null default 'hectareas_dia' check (basis in ('hectareas', 'hectareas_dia', 'dias', 'kg_alimento', 'iguales')),
  total       numeric(14,2) not null default 0,
  note        text,
  status      text not null default 'aplicado' check (status in ('aplicado', 'anulado')),
  created_at  timestamptz not null default now(),
  created_by  uuid references auth.users(id) on delete set null default auth.uid(),
  voided_at   timestamptz,
  voided_by   uuid references auth.users(id) on delete set null,
  void_reason text
);
create index if not exists liquidaciones_cif_company on public.liquidaciones_cif(company_id, date desc);

create table if not exists public.liquidacion_cif_lineas (
  id             uuid primary key default gen_random_uuid(),
  liquidacion_id uuid not null references public.liquidaciones_cif(id) on delete cascade,
  company_id     uuid not null references public.companies(id) on delete cascade,
  center_id      uuid not null references public.cost_centers(id),
  element_id     uuid references public.cost_elements(id),
  cycle_id       uuid not null references public.cycles(id),
  weight         numeric not null,
  amount         numeric(14,2) not null
);
create index if not exists liquidacion_cif_lineas_doc on public.liquidacion_cif_lineas(liquidacion_id);
create index if not exists liquidacion_cif_lineas_cycle on public.liquidacion_cif_lineas(cycle_id);

alter table public.liquidaciones_cif      enable row level security;
alter table public.liquidacion_cif_lineas enable row level security;
drop policy if exists liquidaciones_cif_select on public.liquidaciones_cif;
drop policy if exists liquidacion_cif_lineas_select on public.liquidacion_cif_lineas;
create policy liquidaciones_cif_select      on public.liquidaciones_cif      for select using (public.is_admin(company_id));
create policy liquidacion_cif_lineas_select on public.liquidacion_cif_lineas for select using (public.is_admin(company_id));
grant select on public.liquidaciones_cif, public.liquidacion_cif_lineas to authenticated;

alter table public.cost_movements drop constraint if exists cost_movements_source_type_check;
alter table public.cost_movements add constraint cost_movements_source_type_check
  check (source_type in ('feeding', 'stocking', 'expense', 'manual', 'traspaso', 'insumo', 'transferencia', 'prorrateo', 'liquidacion_cif'));
alter table public.accounting_entries drop constraint if exists accounting_entries_source_check;
alter table public.accounting_entries add constraint accounting_entries_source_check
  check (source in ('descargo', 'siembra', 'cosecha', 'transferencia', 'prorrateo', 'ajuste_corrida', 'liquidacion_cif'));

-- Centros CIF (901–905) de una camaronera con saldo a la fecha, por elemento.
create or replace function public.liquidacion_cif_saldos(cid uuid, fid uuid, d date)
returns table(center_id uuid, code text, name text, element_id uuid, saldo numeric)
language sql stable security definer set search_path = public as $$
  select c.id, coalesce(c.erp_code, c.path), c.name, m.cost_element_id, round(sum(m.amount), 2)
    from public.cost_centers f
    join public.cost_centers c on c.company_id = f.company_id and c.path like f.path || '.90%'
                              and split_part(substr(c.path, length(f.path) + 2), '.', 1) between '901' and '905'
    join public.cost_movements m on m.cost_center_id = c.id
   where f.company_id = cid and f.farm_id = fid and f.depth = (select min(depth) from public.cost_centers where farm_id = fid)
     and m.date <= d and public.is_admin(cid)
   group by c.id, m.cost_element_id
  having round(sum(m.amount), 2) <> 0
$$;

-- Corridas de piscina de la camaronera en cultivo en el mes de `d`, con su peso según la base (medida en el mes).
create or replace function public.liquidacion_cif_pesos(cid uuid, fid uuid, d date, b text)
returns table(cycle_id uuid, label text, weight numeric)
language sql stable security definer set search_path = public as $$
  with per as (select public.cost_period(d) as p0)
  select y.id, public.cost_pond_label(y.pond_id),
         case coalesce(b, 'hectareas_dia')
           when 'iguales' then 1::numeric
           when 'hectareas' then coalesce(po.hectares, 0)::numeric
           when 'hectareas_dia' then coalesce(po.hectares, 0)::numeric * greatest(least(coalesce(y.closed_at, d), d) - greatest(per.p0, y.stocking_date) + 1, 0)
           when 'dias' then greatest(least(coalesce(y.closed_at, d), d) - greatest(per.p0, y.stocking_date) + 1, 0)::numeric
           when 'kg_alimento' then (select coalesce(sum(fe.kg), 0) from public.feedings fe
                                     where fe.cycle_id = y.id and fe.voided_at is null and fe.date between per.p0 and d)
         end
    from per, public.cycles y join public.ponds po on po.id = y.pond_id
   where y.company_id = cid and po.farm_id = fid and coalesce(po.kind, 'piscina') <> 'precriadero'
     and y.stocking_date is not null and y.stocking_date <= d
     and (y.closed_at is null or y.closed_at >= per.p0)
     and public.is_admin(cid)
   order by 2
$$;

-- Vista previa. p: {date, farm_id, basis}.
create or replace function public.liquidacion_cif_vista(cid uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare d date := coalesce(nullif(p->>'date', '')::date, current_date); fid uuid := nullif(p->>'farm_id', '')::uuid;
        b text := coalesce(nullif(p->>'basis', ''), 'hectareas_dia'); tot numeric; wt numeric;
begin
  if not public.is_admin(cid) then raise exception 'Solo la administración puede pasar el CIF al activo biológico' using errcode = '42501'; end if;
  select coalesce(sum(saldo), 0) into tot from public.liquidacion_cif_saldos(cid, fid, d);
  select coalesce(sum(weight), 0) into wt from public.liquidacion_cif_pesos(cid, fid, d, b);
  return jsonb_build_object(
    'total', tot,
    'centros', coalesce((select jsonb_agg(jsonb_build_object('center_id', center_id, 'code', code, 'name', name, 'saldo', s) order by code)
                           from (select center_id, code, name, sum(saldo) as s from public.liquidacion_cif_saldos(cid, fid, d) group by 1, 2, 3) x), '[]'),
    'corridas', coalesce((select jsonb_agg(jsonb_build_object('cycle_id', cycle_id, 'label', label, 'weight', weight,
                                   'pct', case when wt > 0 then round(weight / wt * 100, 2) end,
                                   'amount', case when wt > 0 then round(tot * weight / wt, 2) end) order by label)
                            from public.liquidacion_cif_pesos(cid, fid, d, b) where weight > 0), '[]'));
end $$;

-- Cuentas de un centro (por código) con su parte: lo que entró por descargos, siembra, prorrateos, transferencias y
-- liquidaciones de CIF, neto. Sin las cuentas de cosecha ni de ajustes. Generaliza corrida_cuentas_etapa (0052).
create or replace function public.centro_cuentas(cid uuid, p_code text)
returns table(account text, name text, share numeric)
language sql stable security definer set search_path = public as $$
  with a as (select * from public.harvest_accounts(cid)),
  x as (
    select l.account_code as account, max(l.account_name) as name, sum(l.debit - l.credit) as amt
      from public.accounting_entry_lines l
      join public.accounting_entries e on e.id = l.entry_id
     where e.company_id = cid and e.status <> 'anulado'
       and e.source in ('descargo', 'siembra', 'prorrateo', 'transferencia', 'liquidacion_cif')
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

-- Diario de una liquidación de CIF.
create or replace function public.accounting_build_liquidacion_cif(lid uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare t public.liquidaciones_cif; a record; k record; lns jsonb; lbl text; descr text; r record; tot numeric; big text; bigv numeric;
begin
  select * into t from public.liquidaciones_cif where id = lid;
  if not found then return null; end if;
  if t.status = 'anulado' then
    update public.accounting_entries set status = 'anulado', updated_at = now()
     where company_id = t.company_id and source = 'liquidacion_cif' and source_id = lid and exported_at is null;
    return null;
  end if;
  select * into a from public.harvest_accounts(t.company_id);
  lbl := 'CIF-' || lpad(t.doc_number::text, 6, '0');
  descr := 'CIF al activo biológico ' || lbl || ' · ' || coalesce((select name from public.farms where id = t.farm_id), '') || ' · '
           || case t.basis when 'hectareas' then 'por hectáreas' when 'hectareas_dia' then 'por hectáreas-día' when 'dias' then 'por días de corrida'
                           when 'kg_alimento' then 'por kg de alimento' else 'en partes iguales' end
           || coalesce(' · ' || nullif(trim(t.note), ''), '');
  -- Debe: animales vivos con el centro .30 de cada corrida.
  select coalesce(jsonb_agg(jsonb_build_object('account', a.animals, 'name', a.animals_name, 'center', public.corrida_centro(x.cycle_id, '30'),
           'debit', greatest(x.amt, 0), 'credit', greatest(-x.amt, 0), 'description', 'CIF al activo biológico · ' || public.cost_pond_label(y.pond_id))), '[]')
    into lns
    from (select cycle_id, sum(amount) as amt from public.liquidacion_cif_lineas where liquidacion_id = lid group by cycle_id) x
    join public.cycles y on y.id = x.cycle_id;
  -- Haber: cada centro CIF en las cuentas por las que entró su costo (centavos a la mayor).
  for r in select l.center_id, coalesce(c.erp_code, c.path) as code, c.name, sum(l.amount) as amt
             from public.liquidacion_cif_lineas l join public.cost_centers c on c.id = l.center_id
            where l.liquidacion_id = lid group by l.center_id, c.erp_code, c.path, c.name loop
    tot := 0; big := null; bigv := -1;
    for k in select * from public.centro_cuentas(t.company_id, r.code) order by share desc, account loop
      lns := lns || jsonb_build_array(jsonb_build_object('account', k.account, 'name', k.name, 'center', r.code,
               'debit', 0, 'credit', round(r.amt * k.share, 2), 'description', 'CIF al activo biológico · ' || r.name));
      tot := tot + round(r.amt * k.share, 2);
      if k.share > bigv then big := k.account; bigv := k.share; end if;
    end loop;
    if big is null then
      lns := lns || jsonb_build_array(jsonb_build_object('account', null, 'name', null, 'center', r.code, 'debit', 0, 'credit', round(r.amt, 2),
               'description', 'CIF al activo biológico · ' || r.name));
    elsif tot <> round(r.amt, 2) then
      lns := lns || jsonb_build_array(jsonb_build_object('account', big, 'name', null, 'center', r.code,
               'debit', greatest(tot - round(r.amt, 2), 0), 'credit', greatest(round(r.amt, 2) - tot, 0), 'description', 'Centavos del reparto'));
    end if;
  end loop;
  return public.accounting_put_entry(t.company_id, 'liquidacion_cif', lid, t.date, lbl, descr, lns,
    case when exists (select 1 from jsonb_array_elements(lns) x where x->>'account' is null)
         then 'Un centro CIF no tiene diarios con cuenta: revisa sus prorrateos en Diarios' end);
end $$;

-- Liquidar. p: {date, farm_id, basis, note}. Devuelve el id.
create or replace function public.liquidar_cif(cid uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare d date := coalesce(nullif(p->>'date', '')::date, current_date); fid uuid := nullif(p->>'farm_id', '')::uuid;
        b text := coalesce(nullif(p->>'basis', ''), 'hectareas_dia'); lid uuid; s record; ids uuid[]; ws numeric[]; amts numeric[];
        i int; n int; tot numeric := 0; cy uuid;
begin
  if not public.is_admin(cid) then raise exception 'Solo la administración puede pasar el CIF al activo biológico' using errcode = '42501'; end if;
  if fid is null then raise exception 'Elige la camaronera' using errcode = 'P0001'; end if;
  if d > current_date + 1 then raise exception 'La fecha no puede ser futura' using errcode = 'P0001'; end if;
  if not public.cost_period_is_open(cid, d) then
    raise exception 'El mes % está cerrado: usa una fecha de un mes abierto', to_char(d, 'MM/YYYY') using errcode = 'P0001';
  end if;
  select array_agg(x.cycle_id order by x.label), array_agg(x.weight order by x.label) into ids, ws
    from public.liquidacion_cif_pesos(cid, fid, d, b) x where x.weight > 0;
  n := coalesce(array_length(ids, 1), 0);
  if n = 0 then raise exception 'No hay corridas de piscina en cultivo ese mes con base mayor que cero: cambia la fecha o la base' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.liquidacion_cif_saldos(cid, fid, d)) then
    raise exception 'Los centros CIF de esta camaronera no tienen saldo a esa fecha' using errcode = 'P0001';
  end if;
  insert into public.liquidaciones_cif(company_id, doc_number, date, farm_id, basis, note)
    values (cid, public.next_doc_number(cid, 'liquidaciones_cif'), d, fid, b, nullif(trim(p->>'note'), ''))
    returning id into lid;
  for s in select * from public.liquidacion_cif_saldos(cid, fid, d) order by code, element_id loop
    amts := public.split_by_weight(s.saldo, ws);
    insert into public.cost_movements(company_id, cost_center_id, cost_element_id, date, amount, source_type, source_id, note)
      values (cid, s.center_id, s.element_id, d, -s.saldo, 'liquidacion_cif', lid, 'CIF pasado al activo biológico');
    for i in 1..n loop
      insert into public.liquidacion_cif_lineas(liquidacion_id, company_id, center_id, element_id, cycle_id, weight, amount)
        values (lid, cid, s.center_id, s.element_id, ids[i], ws[i], amts[i]);
      if amts[i] <> 0 then
        insert into public.cost_movements(company_id, cost_center_id, cost_element_id, date, amount, source_type, source_id, note)
          values (cid, public.cost_stage(ids[i], '30'), s.element_id, d, amts[i], 'liquidacion_cif', lid, 'CIF de ' || s.name);
      end if;
    end loop;
    tot := tot + s.saldo;
  end loop;
  update public.liquidaciones_cif set total = tot where id = lid;
  perform public.accounting_build_liquidacion_cif(lid);
  -- Cosechas aún no fijadas y ajustes de cierre de las corridas que recibieron.
  foreach cy in array ids loop perform public.corrida_revalorar(cy); end loop;
  return lid;
end $$;

create or replace function public.anular_liquidacion_cif(lid uuid, reason text) returns void
language plpgsql security definer set search_path = public as $$
declare t public.liquidaciones_cif; cy uuid;
begin
  select * into t from public.liquidaciones_cif where id = lid for update;
  if not found or not public.is_admin(t.company_id) then raise exception 'No se encontró el traslado de CIF' using errcode = '42501'; end if;
  if t.status = 'anulado' then return; end if;
  if coalesce(trim(reason), '') = '' then raise exception 'Escribe el motivo de la anulación' using errcode = 'P0001'; end if;
  if not public.cost_period_is_open(t.company_id, t.date) then
    raise exception 'El mes % está cerrado: no se puede anular', to_char(t.date, 'MM/YYYY') using errcode = 'P0001';
  end if;
  if exists (select 1 from public.accounting_entries where company_id = t.company_id and source = 'liquidacion_cif' and source_id = lid and exported_at is not null) then
    raise exception 'El diario de este traslado ya se exportó al ERP: no se puede anular' using errcode = 'P0001';
  end if;
  delete from public.cost_movements where company_id = t.company_id and source_type = 'liquidacion_cif' and source_id = lid;
  update public.liquidaciones_cif set status = 'anulado', voided_at = now(), voided_by = auth.uid(), void_reason = trim(reason) where id = lid;
  perform public.accounting_build_liquidacion_cif(lid);
  for cy in select distinct cycle_id from public.liquidacion_cif_lineas where liquidacion_id = lid loop
    perform public.corrida_revalorar(cy);
  end loop;
end $$;

-- «Actualizar diarios»: primero los de costos, al final cosechas y ajustes (reparten por las cuentas de los otros).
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
  for r in select id from public.liquidaciones_cif where company_id = cid and date between d1 and d2 order by date, doc_number loop
    perform public.accounting_build_liquidacion_cif(r.id); n := n + 1;
  end loop;
  for r in select id from public.harvests where company_id = cid and date between d1 and d2 and (not legacy or voided_at is not null) order by date, created_at loop
    perform public.accounting_build_harvest(r.id); n := n + 1;
  end loop;
  -- Cierres: se vuelven a calcular (puede haber llegado un costo después de cerrar).
  for r in select id from public.cycles where company_id = cid and closed_at between d1 and d2 loop
    perform public.corrida_cierre(r.id); n := n + 1;
  end loop;
  for r in select id from public.corrida_ajustes where company_id = cid and date between d1 and d2 loop
    perform public.accounting_build_ajuste(r.id); n := n + 1;
  end loop;
  return n;
end $$;

revoke all on function public.centro_cuentas(uuid, text), public.accounting_build_liquidacion_cif(uuid) from public, anon, authenticated;
revoke all on function public.liquidacion_cif_saldos(uuid, uuid, date), public.liquidacion_cif_pesos(uuid, uuid, date, text),
  public.liquidacion_cif_vista(uuid, jsonb), public.liquidar_cif(uuid, jsonb), public.anular_liquidacion_cif(uuid, text) from public, anon;
grant execute on function public.liquidacion_cif_saldos(uuid, uuid, date), public.liquidacion_cif_pesos(uuid, uuid, date, text),
  public.liquidacion_cif_vista(uuid, jsonb), public.liquidar_cif(uuid, jsonb), public.anular_liquidacion_cif(uuid, text) to authenticated;
grant execute on function public.accounting_rebuild(uuid, date, date) to authenticated;


-- Validación al cosechar (Freddy): no se registra una cosecha si su camaronera tiene CIF sin pasar al activo
-- biológico o descargos sin prorratear hasta la fecha de la cosecha. Las cosechas históricas no se validan.
create or replace function public.harvest_cif_pendiente(cyid uuid, d date) returns text
language plpgsql stable security definer set search_path = public as $$
declare cid uuid; fid uuid; cif numeric; pend numeric; n int;
begin
  select y.company_id, p.farm_id into cid, fid from public.cycles y join public.ponds p on p.id = y.pond_id where y.id = cyid;
  if fid is null then return null; end if;
  select coalesce(round(sum(m.amount), 2), 0) into cif
    from public.cost_centers f
    join public.cost_centers c on c.company_id = f.company_id and c.path like f.path || '.90%'
                              and split_part(substr(c.path, length(f.path) + 2), '.', 1) between '901' and '905'
    join public.cost_movements m on m.cost_center_id = c.id
   where f.farm_id = fid and m.date <= d;
  select coalesce(sum(v.amount), 0), count(*) into pend, n from public.prorrateo_pendientes v
   where v.company_id = cid and v.date <= d and (v.farm_id = fid or v.farm_id is null);
  if n > 0 then
    return format('Antes de cosechar prorratea los descargos sin piscina de esta camaronera (%s por USD %s) en Costos › Prorrateo',
                  n, to_char(pend, 'FM999G999G990D00'));
  end if;
  if abs(cif) >= 0.01 then
    return format('Antes de cosechar pasa los CIF de esta camaronera al activo biológico (USD %s en los centros 901–905) en Costos › Prorrateo',
                  to_char(cif, 'FM999G999G990D00'));
  end if;
  return null;
end $$;

create or replace function public.harvests_cif_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare msg text;
begin
  if new.legacy or new.voided_at is not null then return new; end if;
  if tg_op = 'UPDATE' and (new.cycle_id, new.date) is not distinct from (old.cycle_id, old.date) then return new; end if;
  msg := public.harvest_cif_pendiente(new.cycle_id, new.date);
  if msg is not null then raise exception '%', msg using errcode = 'P0001'; end if;
  return new;
end $$;
drop trigger if exists harvests_cif_guard on public.harvests;
create trigger harvests_cif_guard before insert or update of cycle_id, date on public.harvests
  for each row execute function public.harvests_cif_guard();

revoke all on function public.harvests_cif_guard() from public, anon, authenticated;
revoke all on function public.harvest_cif_pendiente(uuid, date) from public, anon;
grant execute on function public.harvest_cif_pendiente(uuid, date) to authenticated;

notify pgrst, 'reload schema';



insert into public.schema_migrations (version, name) values ('0057', 'cif_al_activo') on conflict (version) do nothing;
