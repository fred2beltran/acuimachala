-- 0060: Valor Razonable de Activos Biológicos (NIC 41 / NIIF 13) con conciliación tributaria Ecuador (SRI / NIC 12).
--
-- Aislado del costo histórico (cost_movements / 1.2.03.01.001): no modifica Bodega, Prorrateo, Cosechas, ERP 005
-- ni Cuadre de producción.
-- - Subcuenta separada al activo biológico (por defecto 1.2.03.01.002) para preservar la base fiscal en 1.2.03.01.001.
-- - Método mensual: reverso automático del asiento vigente anterior + registro del nuevo ajuste a la fecha de corte.
-- - Centro de costo de cada piscina (etapa .30) en TODAS las líneas (Activo VR, Ganancia y Pérdida).
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0059. Se puede repetir.

alter table public.inventory_settings
  add column if not exists vr_asset_account text,
  add column if not exists vr_asset_name    text,
  add column if not exists vr_gain_account  text,
  add column if not exists vr_gain_name     text,
  add column if not exists vr_loss_account  text,
  add column if not exists vr_loss_name     text,
  add column if not exists vr_tax_rate      numeric(5,2) not null default 25.00,
  add column if not exists vr_min_weight_g  numeric(6,2) not null default 5.00;

create table if not exists public.valuaciones_nic41 (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null references public.companies(id) on delete cascade,
  doc_number     int not null,
  date           date not null,
  reverses_id    uuid references public.valuaciones_nic41(id) on delete set null,
  total_vrn      numeric(14,2) not null default 0,
  total_book     numeric(14,2) not null default 0,
  total_gain     numeric(14,2) not null default 0,
  total_loss     numeric(14,2) not null default 0,
  net_adjustment numeric(14,2) not null default 0,
  tax_rate       numeric(5,2) not null default 25.00,
  deferred_tax   numeric(14,2) not null default 0,
  note           text,
  status         text not null default 'aplicado' check (status in ('aplicado', 'anulado')),
  created_at     timestamptz not null default now(),
  created_by     uuid references auth.users(id) on delete set null default auth.uid(),
  voided_at      timestamptz,
  voided_by      uuid references auth.users(id) on delete set null,
  void_reason    text
);
create index if not exists valuaciones_nic41_company on public.valuaciones_nic41(company_id, date desc, doc_number desc);

create table if not exists public.valuacion_nic41_lineas (
  id              uuid primary key default gen_random_uuid(),
  valuacion_id    uuid not null references public.valuaciones_nic41(id) on delete cascade,
  company_id      uuid not null references public.companies(id) on delete cascade,
  cycle_id        uuid not null references public.cycles(id),
  pond_label      text not null,
  center_code     text,
  population      bigint,
  avg_weight_g    numeric(8,2),
  biomass_lb      numeric(14,2) not null default 0,
  market_price_lb numeric(10,4) not null default 0,
  harvest_cost_lb numeric(10,4) not null default 0,
  vrn             numeric(14,2) not null default 0,
  book_cost       numeric(14,2) not null default 0,
  adjustment      numeric(14,2) not null default 0,
  note            text
);
create index if not exists valuacion_nic41_lineas_doc on public.valuacion_nic41_lineas(valuacion_id);
create index if not exists valuacion_nic41_lineas_cycle on public.valuacion_nic41_lineas(cycle_id);

alter table public.valuaciones_nic41      enable row level security;
alter table public.valuacion_nic41_lineas enable row level security;
drop policy if exists valuaciones_nic41_select on public.valuaciones_nic41;
drop policy if exists valuacion_nic41_lineas_select on public.valuacion_nic41_lineas;
create policy valuaciones_nic41_select      on public.valuaciones_nic41      for select using (public.is_admin(company_id));
create policy valuacion_nic41_lineas_select on public.valuacion_nic41_lineas for select using (public.is_admin(company_id));
grant select on public.valuaciones_nic41, public.valuacion_nic41_lineas to authenticated;

alter table public.accounting_entries drop constraint if exists accounting_entries_source_check;
alter table public.accounting_entries add constraint accounting_entries_source_check
  check (source in ('descargo', 'siembra', 'cosecha', 'transferencia', 'prorrateo', 'ajuste_corrida', 'valor_razonable'));

-- Cuentas configuradas para Valor Razonable (NIC 41).
create or replace function public.vr_accounts(cid uuid)
returns table(
  asset text, asset_name text,
  gain text, gain_name text,
  loss text, loss_name text,
  tax_rate numeric, min_weight_g numeric
)
language sql stable security definer set search_path = public as $$
  select
    coalesce(nullif(trim(s.vr_asset_account), ''), '1.2.03.01.002'),
    coalesce(nullif(trim(s.vr_asset_name), ''), 'ACTIVO BIOLÓGICO - AJUSTE VALOR RAZONABLE (NIC 41)'),
    coalesce(nullif(trim(s.vr_gain_account), ''), '4.1.04.01.001'),
    coalesce(nullif(trim(s.vr_gain_name), ''), 'GANANCIA POR AJUSTE DE ACTIVOS BIOLÓGICOS (NIC 41)'),
    coalesce(nullif(trim(s.vr_loss_account), ''), '5.1.03.02.001'),
    coalesce(nullif(trim(s.vr_loss_name), ''), 'PÉRDIDA POR AJUSTE DE ACTIVOS BIOLÓGICOS (NIC 41)'),
    coalesce(s.vr_tax_rate, 25.00),
    coalesce(s.vr_min_weight_g, 5.00)
  from (select 1) x
  left join public.inventory_settings s on s.company_id = cid
$$;

-- Corridas abiertas candidatas a valuación a fecha d, con biomasa del último muestreo, saldo en libros y ajuste previo.
create or replace function public.vr_candidatos(cid uuid, d date)
returns table(
  cycle_id uuid,
  pond_label text,
  farm_name text,
  center_code text,
  stocking_date date,
  population bigint,
  avg_weight_g numeric,
  biomass_lb numeric,
  book_cost numeric,
  prev_adjustment numeric
)
language plpgsql stable security definer set search_path = public as $$
declare prev_id uuid;
begin
  if not public.is_admin(cid) then raise exception 'Solo la administración puede consultar valor razonable' using errcode = '42501'; end if;
  select v.id into prev_id from public.valuaciones_nic41 v
   where v.company_id = cid and v.status = 'aplicado' and v.date <= d
   order by v.date desc, v.doc_number desc limit 1;

  return query
  with base as (
    select
      y.id as cyid,
      p.name as pond_name,
      coalesce(f.name, 'Sin camaronera') as fname,
      public.stage_center_code(y.id, '30') as ccode,
      y.stocking_date as sdate,
      coalesce(
        public.corrida_poblacion(y.id, d, null),
        greatest(
          coalesce(y.larvae_stocked, 0) - coalesce((
            select sum(round(h.pounds * 453.59237 / h.avg_weight_g))::bigint
              from public.harvests h
             where h.cycle_id = y.id and h.voided_at is null and h.date <= d and h.avg_weight_g > 0
          ), 0),
          0
        )
      )::bigint as pop,
      (select s.avg_weight_g from public.samplings s
        where s.cycle_id = y.id and s.voided_at is null and s.avg_weight_g > 0 and s.date <= d
        order by s.date desc, s.created_at desc limit 1) as wt,
      coalesce((select round(sum(cs.saldo), 2) from public.corrida_saldos(y.id, d, null, null) cs), 0) as bcost
    from public.cycles y
    join public.ponds p on p.id = y.pond_id
    left join public.farms f on f.id = p.farm_id
   where y.company_id = cid
     and y.closed_at is null
     and y.stocking_date is not null
     and y.stocking_date <= d
     and coalesce(p.kind, 'piscina') <> 'precriadero'
  )
  select
    b.cyid,
    b.pond_name,
    b.fname,
    b.ccode,
    b.sdate,
    b.pop,
    b.wt,
    case when b.pop > 0 and b.wt is not null and b.wt > 0 then round((b.pop * b.wt) / 453.59237, 2) else 0::numeric end,
    b.bcost,
    coalesce((select l.adjustment from public.valuacion_nic41_lineas l where l.valuacion_id = prev_id and l.cycle_id = b.cyid limit 1), 0::numeric)
  from base b
  order by b.fname, b.pond_name;
end $$;

-- Genera o reconstruye el diario contable de una valuación NIC 41 (incluye reverso automático de la valuación previa).
-- Centro de costo de cada piscina en TODAS las líneas.
create or replace function public.accounting_build_valor_razonable(vid uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v public.valuaciones_nic41;
  prev public.valuaciones_nic41;
  a record;
  eid uuid;
  ex timestamptz;
  td numeric;
  tc numeric;
  label text;
  prev_label text;
  descr text;
begin
  select * into v from public.valuaciones_nic41 where id = vid;
  if not found then return null; end if;
  select id, exported_at into eid, ex from public.accounting_entries where company_id = v.company_id and source = 'valor_razonable' and source_id = vid;
  if ex is not null then return eid; end if;
  if v.status = 'anulado' then
    update public.accounting_entries set status = 'anulado', updated_at = now() where id = eid;
    return eid;
  end if;

  select * into a from public.vr_accounts(v.company_id);
  label := 'VRN-' || lpad(v.doc_number::text, 6, '0');
  if v.reverses_id is not null then
    select * into prev from public.valuaciones_nic41 where id = v.reverses_id;
    prev_label := 'VRN-' || lpad(prev.doc_number::text, 6, '0');
  end if;

  descr := 'Ajuste Valor Razonable NIC 41 ' || label
           || case when prev_label is not null then ' (reversa ' || prev_label || ')' else '' end
           || coalesce(' · ' || nullif(trim(v.note), ''), '');

  if eid is null then
    insert into public.accounting_entries(company_id, source, source_id, date, doc, description)
      values (v.company_id, 'valor_razonable', vid, v.date, label, descr) returning id into eid;
  else
    update public.accounting_entries set date = v.date, doc = label, description = descr, updated_at = now() where id = eid;
    delete from public.accounting_entry_lines where entry_id = eid;
  end if;

  insert into public.accounting_entry_lines(entry_id, company_id, line_no, account_code, account_name, cost_center_code, debit, credit, description)
  select eid, v.company_id, row_number() over (order by grp, ord, center nulls last, side), acct, nm, center, deb, cred, d
  from (
    -- 1. Reverso automático de la valuación vigente anterior (si existe)
    select 1 as grp, 1 as ord, 1 as side,
           case when l.adjustment > 0 then a.gain else a.asset end as acct,
           case when l.adjustment > 0 then a.gain_name else a.asset_name end as nm,
           l.center_code as center,
           abs(l.adjustment) as deb, 0::numeric as cred,
           'Reverso ' || prev_label || ' · ' || l.pond_label as d
      from public.valuacion_nic41_lineas l
     where v.reverses_id is not null and l.valuacion_id = v.reverses_id and l.adjustment <> 0
    union all
    select 1 as grp, 1 as ord, 2 as side,
           case when l.adjustment > 0 then a.asset else a.loss end as acct,
           case when l.adjustment > 0 then a.asset_name else a.loss_name end as nm,
           l.center_code as center,
           0::numeric as deb, abs(l.adjustment) as cred,
           'Reverso ' || prev_label || ' · ' || l.pond_label as d
      from public.valuacion_nic41_lineas l
     where v.reverses_id is not null and l.valuacion_id = v.reverses_id and l.adjustment <> 0

    union all

    -- 2. Nuevo ajuste NIC 41 por piscina (ganancia: Debe Activo VR / Haber Ganancia; pérdida: Debe Pérdida / Haber Activo VR)
    select 2 as grp, case when l.adjustment > 0 then 1 else 2 end as ord, 1 as side,
           case when l.adjustment > 0 then a.asset else a.loss end as acct,
           case when l.adjustment > 0 then a.asset_name else a.loss_name end as nm,
           l.center_code as center,
           abs(l.adjustment) as deb, 0::numeric as cred,
           l.pond_label || ' - Ajuste NIC 41 (' || case when l.adjustment > 0 then 'Ganancia' else 'Pérdida' end || ')'
             || coalesce(' · ' || nullif(trim(l.note), ''), '') as d
      from public.valuacion_nic41_lineas l
     where l.valuacion_id = vid and l.adjustment <> 0
    union all
    select 2 as grp, case when l.adjustment > 0 then 1 else 2 end as ord, 2 as side,
           case when l.adjustment > 0 then a.gain else a.asset end as acct,
           case when l.adjustment > 0 then a.gain_name else a.asset_name end as nm,
           l.center_code as center,
           0::numeric as deb, abs(l.adjustment) as cred,
           l.pond_label || ' - Ajuste NIC 41 (' || case when l.adjustment > 0 then 'Ganancia' else 'Pérdida' end || ')'
             || coalesce(' · ' || nullif(trim(l.note), ''), '') as d
      from public.valuacion_nic41_lineas l
     where l.valuacion_id = vid and l.adjustment <> 0
  ) x;

  select coalesce(sum(debit), 0), coalesce(sum(credit), 0) into td, tc from public.accounting_entry_lines where entry_id = eid;
  update public.accounting_entries set
    total_debit = td,
    total_credit = tc,
    missing = case when td = 0 then 'Sin valor' end,
    status = case when td > 0 and td = tc then 'listo' else 'incompleto' end,
    updated_at = now()
  where id = eid;
  return eid;
end $$;

-- Registra una valuación a Valor Razonable (NIC 41) y genera su diario contable (reversando la anterior si existe).
create or replace function public.crear_valor_razonable(cid uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  d date := coalesce(nullif(p->>'date', '')::date, current_date);
  prev_id uuid;
  vid uuid;
  a record;
  ln jsonb;
  cy record;
  cc text;
  bio numeric;
  mp numeric;
  hc numeric;
  vrn numeric;
  bcost numeric;
  adj numeric;
  t_vrn numeric := 0;
  t_book numeric := 0;
  t_gain numeric := 0;
  t_loss numeric := 0;
  t_net numeric := 0;
  cnt int := 0;
begin
  if not public.is_admin(cid) then raise exception 'Solo la administración puede registrar valor razonable' using errcode = '42501'; end if;
  if d > current_date + 1 then raise exception 'La fecha no puede ser futura'; end if;
  if not public.cost_period_is_open(cid, d) then
    raise exception 'El mes % está cerrado: usa una fecha de un mes abierto', to_char(d, 'MM/YYYY') using errcode = 'P0001';
  end if;

  select * into a from public.vr_accounts(cid);
  select v.id into prev_id from public.valuaciones_nic41 v
   where v.company_id = cid and v.status = 'aplicado' and v.date <= d
   order by v.date desc, v.doc_number desc limit 1;

  insert into public.valuaciones_nic41(company_id, doc_number, date, reverses_id, tax_rate, note)
  values (cid, public.next_doc_number(cid, 'valuaciones_nic41'), d, prev_id, a.tax_rate, nullif(trim(p->>'note'), ''))
  returning id into vid;

  for ln in select * from jsonb_array_elements(coalesce(p->'lines', '[]'::jsonb)) loop
    select y.id, y.company_id, y.closed_at, po.name as pond_name into cy
      from public.cycles y join public.ponds po on po.id = y.pond_id
     where y.id = (ln->>'cycle_id')::uuid and y.company_id = cid;
    if not found then continue; end if;
    bio := round(coalesce(nullif(ln->>'biomass_lb', '')::numeric, 0), 2);
    mp := coalesce(nullif(ln->>'market_price_lb', '')::numeric, 0);
    hc := coalesce(nullif(ln->>'harvest_cost_lb', '')::numeric, 0);
    bcost := coalesce((select round(sum(cs.saldo), 2) from public.corrida_saldos(cy.id, d, null, null) cs), 0);
    vrn := round(greatest(bio * (mp - hc), 0), 2);
    adj := round(vrn - bcost, 2);
    cc := public.stage_center_code(cy.id, '30');

    insert into public.valuacion_nic41_lineas(
      valuacion_id, company_id, cycle_id, pond_label, center_code,
      population, avg_weight_g, biomass_lb, market_price_lb, harvest_cost_lb,
      vrn, book_cost, adjustment, note
    ) values (
      vid, cid, cy.id, cy.pond_name, cc,
      nullif(ln->>'population', '')::bigint,
      nullif(ln->>'avg_weight_g', '')::numeric,
      bio, mp, hc, vrn, bcost, adj,
      nullif(trim(ln->>'note'), '')
    );

    t_vrn := t_vrn + vrn;
    t_book := t_book + bcost;
    if adj > 0 then t_gain := t_gain + adj;
    elsif adj < 0 then t_loss := t_loss + abs(adj);
    end if;
    t_net := t_net + adj;
    if adj <> 0 then cnt := cnt + 1; end if;
  end loop;

  if cnt = 0 and prev_id is null then
    raise exception 'No hay ninguna piscina con ajuste distinto de cero para registrar';
  end if;

  update public.valuaciones_nic41 set
    total_vrn = round(t_vrn, 2),
    total_book = round(t_book, 2),
    total_gain = round(t_gain, 2),
    total_loss = round(t_loss, 2),
    net_adjustment = round(t_net, 2),
    deferred_tax = round(t_net * (a.tax_rate / 100.0), 2)
  where id = vid;

  perform public.accounting_build_valor_razonable(vid);
  return vid;
end $$;

create or replace function public.anular_valor_razonable(vid uuid, reason text) returns void
language plpgsql security definer set search_path = public as $$
declare v public.valuaciones_nic41;
begin
  select * into v from public.valuaciones_nic41 where id = vid for update;
  if not found or not public.is_admin(v.company_id) then raise exception 'No se encontró la valuación' using errcode = '42501'; end if;
  if v.status = 'anulado' then return; end if;
  if coalesce(trim(reason), '') = '' then raise exception 'Escribe el motivo de la anulación'; end if;
  if not public.cost_period_is_open(v.company_id, v.date) then
    raise exception 'El mes % está cerrado: no se puede anular', to_char(v.date, 'MM/YYYY') using errcode = 'P0001';
  end if;
  if exists (select 1 from public.accounting_entries where company_id = v.company_id and source = 'valor_razonable' and source_id = vid and exported_at is not null) then
    raise exception 'El diario de esta valuación ya se exportó al ERP: no se puede anular' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.valuaciones_nic41 where reverses_id = vid and status = 'aplicado') then
    raise exception 'Existe una valuación posterior vigente que ya reversó esta valuación: anula primero la más reciente' using errcode = 'P0001';
  end if;
  update public.valuaciones_nic41 set status = 'anulado', voided_at = now(), voided_by = auth.uid(), void_reason = trim(reason) where id = vid;
  perform public.accounting_build_valor_razonable(vid);
end $$;

-- Incluir valuaciones NIC 41 en accounting_rebuild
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
  for r in select id from public.valuaciones_nic41 where company_id = cid and date between d1 and d2 order by date, doc_number loop
    perform public.accounting_build_valor_razonable(r.id); n := n + 1;
  end loop;
  return n;
end $$;

revoke all on function public.accounting_build_valor_razonable(uuid) from public, anon, authenticated;
revoke all on function public.vr_accounts(uuid), public.vr_candidatos(uuid, date), public.crear_valor_razonable(uuid, jsonb), public.anular_valor_razonable(uuid, text) from public, anon;
grant execute on function public.vr_accounts(uuid), public.vr_candidatos(uuid, date), public.crear_valor_razonable(uuid, jsonb), public.anular_valor_razonable(uuid, text) to authenticated;
grant execute on function public.accounting_rebuild(uuid, date, date) to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0060', 'valor_razonable_nic41') on conflict (version) do nothing;
