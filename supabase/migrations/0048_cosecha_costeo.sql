-- 0048: costeo de la cosecha y su diario por etapa (propuesta aprobada por Freddy, 2026-12-11).
--
-- Reglas:
-- - Raleo: se valora el mismo día por la parte de la biomasa que sale.
--     % = libras del raleo ÷ biomasa estimada (población × peso promedio ÷ 453,59237).
--     Población: la escrita en la cosecha o, si no, el último muestreo con población hasta esa fecha
--     menos los animales cosechados después. Costo = saldo de cada etapa (.10, .20, .30, .50, .90) × %
--     + el saldo entero de .40 (pesca de ese raleo).
-- - Cosecha final: se lleva el 100 % del saldo que queda en cada etapa (la mortalidad normal la absorbe
--   el camarón cosechado). Solo una por corrida; no hay raleos después de la final.
-- - Diario: Debe inventario de camarón cosechado (entero 1.1.07.01.001 o cola 1.1.07.01.002) con el centro .40
--   / Haber 1.2.03.01.001 ANIMALES VIVOS EN CRECIMIENTO con el centro de CADA etapa. Así cada centro queda en cero.
-- - Mortalidad anormal (solo administración): % de animales perdidos × saldo de .10/.20/.30/.50/.90 a la fecha.
--   Diario: Debe 5.1.03.01.001 CAPACIDAD NO UTILIZADA Y MORTALIDAD ANORMAL con el centro .90 / Haber 1.2.03.01.001
--   por etapa.
-- - Cierre de la corrida (.50): lo que quede en 1.2.03.01.001 (costos llegados después de la final) va en un
--   ajuste de cierre: Debe 5.1.01.01.001 COSTO DE VENTAS CAMARÓN ENTERO (con cosecha final) o la de mortalidad
--   anormal (corrida sin cosecha) con el centro .50 / Haber 1.2.03.01.001 por etapa. Al reabrir, se anula.
-- - El costo de una cosecha queda fijo cuando su diario se exporta. Mientras no, cambia si se corrige la cosecha,
--   se anula o se registra antes otra cosecha o una mortalidad.
-- - Las cosechas anteriores a esta migración quedan como histórico (legacy): no se vuelven a valorar ni sus diarios
--   se rearman (Freddy, 2026-12-11).
-- - Las cuentas se cambian en Administración › Cuentas contables.
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0047. No borra datos y se puede repetir.

-- 1. Datos de la cosecha ----------------------------------------------------------------------------------------

alter table public.harvests
  add column if not exists population_est bigint,
  add column if not exists emergency      boolean not null default false,
  add column if not exists cost           numeric(14,2),
  add column if not exists cost_pct       numeric(9,6),
  add column if not exists biomass_lb     numeric(14,2),
  add column if not exists valued_at      timestamptz;

-- Las cosechas que ya existen quedan como histórico (default true al crear la columna; las nuevas, false).
do $$ begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'harvests' and column_name = 'legacy') then
    alter table public.harvests add column legacy boolean not null default true;
    alter table public.harvests alter column legacy set default false;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'harvests_population_est_check') then
    alter table public.harvests add constraint harvests_population_est_check check (population_est is null or population_est > 0) not valid;
  end if;
end $$;

-- Cuentas (Administración › Cuentas contables). Valores que dio Freddy el 2026-12-11.
alter table public.inventory_settings
  add column if not exists harvest_item_code_cola text,
  add column if not exists harvest_entero_account text default '1.1.07.01.001',
  add column if not exists harvest_entero_name    text default 'CAMARÓN ENTERO COSECHADO',
  add column if not exists harvest_cola_account   text default '1.1.07.01.002',
  add column if not exists harvest_cola_name      text default 'CAMARÓN COLA COSECHADO',
  add column if not exists animals_account        text default '1.2.03.01.001',
  add column if not exists animals_name           text default 'ANIMALES VIVOS EN CRECIMIENTO',
  add column if not exists mortality_account      text default '5.1.03.01.001',
  add column if not exists mortality_name         text default 'CAPACIDAD NO UTILIZADA Y MORTALIDAD ANORMAL',
  add column if not exists close_account          text default '5.1.01.01.001',
  add column if not exists close_name             text default 'COSTO DE VENTAS CAMARÓN ENTERO';

-- 2. Tablas -----------------------------------------------------------------------------------------------------

-- Cuánto sacó cada cosecha de cada etapa de su corrida.
create table if not exists public.harvest_cost_lines (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  harvest_id uuid not null references public.harvests(id) on delete cascade,
  stage      text not null,
  center_id  uuid references public.cost_centers(id) on delete set null,
  amount     numeric(14,2) not null
);
create index if not exists harvest_cost_lines_harvest on public.harvest_cost_lines(harvest_id);

-- Ajustes de la corrida: mortalidad anormal (administración) y ajuste de cierre (automático al cerrar).
create table if not exists public.corrida_ajustes (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies(id) on delete cascade,
  cycle_id    uuid not null references public.cycles(id) on delete cascade,
  kind        text not null check (kind in ('mortalidad', 'cierre')),
  doc_number  int,
  date        date not null,
  animals     bigint,
  population  bigint,
  pct         numeric(9,6),
  amount      numeric(14,2) not null default 0,
  reason      text,
  status      text not null default 'activo' check (status in ('activo', 'anulado')),
  voided_at   timestamptz,
  void_reason text,
  created_by  uuid references auth.users(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now()
);
create index if not exists corrida_ajustes_cycle on public.corrida_ajustes(cycle_id);

create table if not exists public.corrida_ajuste_lineas (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  ajuste_id  uuid not null references public.corrida_ajustes(id) on delete cascade,
  stage      text not null,
  center_id  uuid references public.cost_centers(id) on delete set null,
  amount     numeric(14,2) not null
);
create index if not exists corrida_ajuste_lineas_ajuste on public.corrida_ajuste_lineas(ajuste_id);

alter table public.harvest_cost_lines    enable row level security;
alter table public.corrida_ajustes       enable row level security;
alter table public.corrida_ajuste_lineas enable row level security;
drop policy if exists harvest_cost_lines_select on public.harvest_cost_lines;
drop policy if exists corrida_ajustes_select on public.corrida_ajustes;
drop policy if exists corrida_ajuste_lineas_select on public.corrida_ajuste_lineas;
create policy harvest_cost_lines_select    on public.harvest_cost_lines    for select using (public.is_admin(company_id));
create policy corrida_ajustes_select       on public.corrida_ajustes       for select using (public.is_admin(company_id));
create policy corrida_ajuste_lineas_select on public.corrida_ajuste_lineas for select using (public.is_admin(company_id));
grant select on public.harvest_cost_lines, public.corrida_ajustes, public.corrida_ajuste_lineas to authenticated;

alter table public.accounting_entries drop constraint if exists accounting_entries_source_check;
alter table public.accounting_entries add constraint accounting_entries_source_check
  check (source in ('descargo', 'siembra', 'cosecha', 'transferencia', 'prorrateo', 'ajuste_corrida'));

-- 3. Saldos y población -----------------------------------------------------------------------------------------

-- Saldo de la corrida en 1.2.03.01.001 por etapa: lo cargado (hasta `upto`, o todo) menos lo que ya sacaron las
-- cosechas anteriores a `h_id` (todas si h_id es null) y las mortalidades hasta `upto`. Sin contar el ajuste `aj_id`.
create or replace function public.corrida_saldos(cyid uuid, upto date, h_id uuid, aj_id uuid)
returns table(stage text, saldo numeric)
language sql stable security definer set search_path = public as $$
  with k as (select c.id, c.path from public.cost_centers c where c.cycle_id = cyid),
  st as (select c.id, c.code from public.cost_centers c join k on c.parent_id = k.id where c.kind = 'etapa'),
  h0 as (select date, created_at, id from public.harvests where id = h_id),
  x as (
    select coalesce(st.code, '30') as stage, m.amount
      from public.cost_movements m
      join public.cost_centers c on c.id = m.cost_center_id
      join k on c.id = k.id or c.path like k.path || '.%'
      left join st on st.id = c.id
     where upto is null or m.date <= upto
    union all
    select l.stage, -l.amount
      from public.harvest_cost_lines l join public.harvests h on h.id = l.harvest_id
     where h.cycle_id = cyid and h.voided_at is null and not h.legacy and h.id is distinct from h_id
       and (h_id is null or (h.date, h.created_at, h.id) < (select h0.date, h0.created_at, h0.id from h0))
    union all
    select l.stage, -l.amount
      from public.corrida_ajuste_lineas l join public.corrida_ajustes a on a.id = l.ajuste_id
     where a.cycle_id = cyid and a.status = 'activo' and a.id is distinct from aj_id
       and (upto is null or a.date <= upto)
  )
  select x.stage, sum(x.amount) from x group by x.stage order by x.stage
$$;

-- Población en la piscina a una fecha: último muestreo con población menos lo cosechado después (sin `skip`).
create or replace function public.corrida_poblacion(cyid uuid, d date, skip uuid) returns bigint
language plpgsql stable security definer set search_path = public as $$
declare s record;
begin
  select date, estimated_population into s from public.samplings
   where cycle_id = cyid and voided_at is null and estimated_population is not null and date <= d
   order by date desc, created_at desc limit 1;
  if not found then return null; end if;
  return s.estimated_population - coalesce((
    select sum(round(h.pounds * 453.59237 / h.avg_weight_g))::bigint from public.harvests h
     where h.cycle_id = cyid and h.voided_at is null and h.id is distinct from skip
       and h.date > s.date and h.date <= d and h.avg_weight_g > 0), 0);
end $$;

-- Centro (código ERP) de una etapa de la corrida.
create or replace function public.corrida_centro(cyid uuid, stage text) returns text
language sql security definer set search_path = public as $$
  select coalesce(c.erp_code, c.path) from public.cost_centers c where c.id = public.cost_stage(cyid, stage)
$$;

-- 4. Diarios ----------------------------------------------------------------------------------------------------

-- Escribe un diario con líneas ya armadas: lns = [{account, name, center, debit, credit, description}].
-- `miss` = motivo de incompleto. Un diario exportado no se toca. Devuelve el id.
create or replace function public.accounting_put_entry(cid uuid, src text, sid uuid, d date, p_doc text, p_desc text,
                                                       lns jsonb, miss text) returns uuid
language plpgsql security definer set search_path = public as $$
declare eid uuid; ex timestamptz; td numeric; tc numeric;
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
  insert into public.accounting_entry_lines(entry_id, company_id, line_no, account_code, account_name, cost_center_code, debit, credit, description)
  select eid, cid, row_number() over (order by (l.debit > 0) desc, l.account nulls last, l.center nulls last),
         l.account, l.name, l.center, round(l.debit, 2), round(l.credit, 2), l.description
    from jsonb_to_recordset(lns) as l(account text, name text, center text, debit numeric, credit numeric, description text)
   where round(coalesce(l.debit, 0), 2) <> 0 or round(coalesce(l.credit, 0), 2) <> 0;
  select coalesce(sum(debit), 0), coalesce(sum(credit), 0) into td, tc from public.accounting_entry_lines where entry_id = eid;
  update public.accounting_entries set total_debit = td, total_credit = tc,
    missing = coalesce(miss, case when td = 0 then 'Sin valor' end),
    status = case when miss is null and td > 0 and td = tc then 'listo' else 'incompleto' end,
    updated_at = now()
  where id = eid;
  return eid;
end $$;

-- Cuentas de la cosecha de la empresa (con los valores que dio Freddy si no hay configuración).
create or replace function public.harvest_accounts(cid uuid)
returns table(entero text, entero_name text, cola text, cola_name text, animals text, animals_name text,
              mortality text, mortality_name text, close text, close_name text)
language sql stable security definer set search_path = public as $$
  select coalesce(nullif(trim(s.harvest_entero_account), ''), '1.1.07.01.001'), coalesce(s.harvest_entero_name, 'CAMARÓN ENTERO COSECHADO'),
         coalesce(nullif(trim(s.harvest_cola_account), ''), '1.1.07.01.002'),   coalesce(s.harvest_cola_name, 'CAMARÓN COLA COSECHADO'),
         coalesce(nullif(trim(s.animals_account), ''), '1.2.03.01.001'),        coalesce(s.animals_name, 'ANIMALES VIVOS EN CRECIMIENTO'),
         coalesce(nullif(trim(s.mortality_account), ''), '5.1.03.01.001'),      coalesce(s.mortality_name, 'CAPACIDAD NO UTILIZADA Y MORTALIDAD ANORMAL'),
         case when s.company_id is null then '5.1.01.01.001' else nullif(trim(s.close_account), '') end,
         coalesce(s.close_name, case when s.company_id is null then 'COSTO DE VENTAS CAMARÓN ENTERO' end)
    from (select 1) one left join public.inventory_settings s on s.company_id = cid
$$;

create or replace function public.harvest_label(n int) returns text
language sql immutable as $$ select case when n is null then 'COS' else 'COS-' || lpad(n::text, 6, '0') end $$;

-- Diario de una cosecha (no histórica).
create or replace function public.accounting_build_harvest(hid uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare h public.harvests; a record; lbl text; label text; lns jsonb; inv text; invn text; miss text;
begin
  select * into h from public.harvests where id = hid;
  if not found or h.legacy then return null; end if;
  if h.voided_at is not null then
    update public.accounting_entries set status = 'anulado', updated_at = now()
     where company_id = h.company_id and source = 'cosecha' and source_id = hid and exported_at is null;
    return null;
  end if;
  select * into a from public.harvest_accounts(h.company_id);
  inv := case when h.presentation = 'cola' then a.cola else a.entero end;
  invn := case when h.presentation = 'cola' then a.cola_name else a.entero_name end;
  select coalesce(f.name || ' ', '') || p.name into label
    from public.cycles y join public.ponds p on p.id = y.pond_id left join public.farms f on f.id = p.farm_id where y.id = h.cycle_id;
  lbl := public.harvest_label(h.doc_number);
  -- Debe: inventario con el centro .40. Haber: animales vivos con el centro de cada etapa (un saldo negativo va al debe).
  select jsonb_build_array(jsonb_build_object('account', inv, 'name', invn, 'center', public.corrida_centro(h.cycle_id, '40'),
           'debit', greatest(coalesce(h.cost, 0), 0), 'credit', greatest(-coalesce(h.cost, 0), 0),
           'description', 'Cosecha ' || label || ' · ' || to_char(h.pounds, 'FM999G999G990D00') || ' lb'))
         || coalesce(jsonb_agg(jsonb_build_object('account', a.animals, 'name', a.animals_name, 'center', public.corrida_centro(h.cycle_id, l.stage),
              'debit', greatest(-l.amount, 0), 'credit', greatest(l.amount, 0),
              'description', 'Costo de la corrida, etapa ' || l.stage) order by l.stage), '[]')
    into lns from public.harvest_cost_lines l where l.harvest_id = hid;
  miss := case when coalesce(h.cost, 0) = 0 then 'La corrida no tiene costos cargados' end;
  return public.accounting_put_entry(h.company_id, 'cosecha', hid, h.date, lbl,
    'Cosecha ' || label || ' · ' || coalesce(h.harvest_type, 'final')
      || case when h.harvest_type = 'raleo' and h.cost_pct is not null
              then ' · ' || to_char(h.cost_pct * 100, 'FM990D00') || ' % de la biomasa' else '' end
      || ' · ' || to_char(h.pounds, 'FM999G999G990D00') || ' lb ' || coalesce(h.presentation, 'entero')
      || case when h.emergency then ' · emergencia' else '' end,
    lns, miss);
end $$;

-- Diario de un ajuste de corrida (mortalidad anormal o cierre).
create or replace function public.accounting_build_ajuste(aid uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare t public.corrida_ajustes; a record; label text; lbl text; ca text; cn text; cc text; descr text; lns jsonb; miss text; final_ok boolean;
begin
  select * into t from public.corrida_ajustes where id = aid;
  if not found then return null; end if;
  if t.status = 'anulado' then
    update public.accounting_entries set status = 'anulado', updated_at = now()
     where company_id = t.company_id and source = 'ajuste_corrida' and source_id = aid and exported_at is null;
    return null;
  end if;
  select * into a from public.harvest_accounts(t.company_id);
  select coalesce(f.name || ' ', '') || p.name into label
    from public.cycles y join public.ponds p on p.id = y.pond_id left join public.farms f on f.id = p.farm_id where y.id = t.cycle_id;
  if t.kind = 'mortalidad' then
    lbl := 'MOR-' || lpad(coalesce(t.doc_number, 0)::text, 6, '0');
    ca := a.mortality; cn := a.mortality_name; cc := public.corrida_centro(t.cycle_id, '90');
    descr := 'Mortalidad anormal ' || label || ' · ' || to_char(coalesce(t.pct, 0) * 100, 'FM990D00') || ' % de la población'
             || coalesce(' · ' || nullif(trim(t.reason), ''), '');
  else
    final_ok := exists (select 1 from public.harvests where cycle_id = t.cycle_id and voided_at is null and not legacy and harvest_type = 'final');
    lbl := 'CIE-' || lpad(coalesce(t.doc_number, 0)::text, 6, '0');
    cc := public.corrida_centro(t.cycle_id, '50');
    if final_ok then
      ca := a.close; cn := a.close_name;
      miss := case when ca is null then 'Elige la cuenta de costo de ventas del ajuste de cierre en Cuentas contables' end;
      descr := 'Cierre ' || label || ' · costos llegados después de la cosecha final';
    else
      ca := a.mortality; cn := a.mortality_name;
      descr := 'Cierre ' || label || ' · corrida sin cosecha final: saldo a pérdida';
    end if;
  end if;
  select jsonb_build_array(jsonb_build_object('account', ca, 'name', cn, 'center', cc,
           'debit', greatest(t.amount, 0), 'credit', greatest(-t.amount, 0), 'description', descr))
         || coalesce(jsonb_agg(jsonb_build_object('account', a.animals, 'name', a.animals_name, 'center', public.corrida_centro(t.cycle_id, l.stage),
              'debit', greatest(-l.amount, 0), 'credit', greatest(l.amount, 0),
              'description', 'Costo de la corrida, etapa ' || l.stage) order by l.stage), '[]')
    into lns from public.corrida_ajuste_lineas l where l.ajuste_id = aid;
  return public.accounting_put_entry(t.company_id, 'ajuste_corrida', aid, t.date, lbl, descr, lns, miss);
end $$;

-- 5. Valoración -------------------------------------------------------------------------------------------------

-- Valora una cosecha (no histórica, con diario sin exportar). Error claro si un raleo no se puede valorar.
create or replace function public.harvest_value(hid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare h public.harvests; pop bigint; w numeric; bio numeric; pct numeric; r record; amt numeric; tot numeric := 0;
begin
  select * into h from public.harvests where id = hid;
  if not found or h.legacy then return; end if;
  if exists (select 1 from public.accounting_entries where source = 'cosecha' and source_id = hid and exported_at is not null) then return; end if;
  delete from public.harvest_cost_lines where harvest_id = hid;
  if h.voided_at is not null then
    update public.harvests set cost = null, cost_pct = null, biomass_lb = null, valued_at = null where id = hid;
    return;
  end if;
  if h.harvest_type = 'raleo' then
    pop := coalesce(h.population_est, public.corrida_poblacion(h.cycle_id, h.date, hid));
    w := coalesce(h.avg_weight_g, (select s.avg_weight_g from public.samplings s
           where s.cycle_id = h.cycle_id and s.voided_at is null and s.avg_weight_g > 0 and s.date <= h.date
           order by s.date desc, s.created_at desc limit 1));
    if pop is null or pop <= 0 then
      raise exception 'Para valorar el raleo falta la población: registra un muestreo de población o escribe la población estimada' using errcode = 'P0001';
    end if;
    if w is null or w <= 0 then
      raise exception 'Para valorar el raleo falta el peso promedio (g)' using errcode = 'P0001';
    end if;
    bio := round(pop * w / 453.59237, 2);
    pct := h.pounds / bio;
    if pct >= 1 then
      raise exception 'Las % lb del raleo igualan o pasan la biomasa estimada (% lb). Revisa la población o registra la cosecha final',
        to_char(h.pounds, 'FM999G999G990'), to_char(bio, 'FM999G999G990') using errcode = 'P0001';
    end if;
    for r in select * from public.corrida_saldos(h.cycle_id, h.date, hid, null) loop
      amt := case when r.stage = '40' then round(r.saldo, 2) else round(r.saldo * pct, 2) end;
      continue when amt = 0;
      insert into public.harvest_cost_lines(company_id, harvest_id, stage, center_id, amount)
        values (h.company_id, hid, r.stage, public.cost_stage(h.cycle_id, r.stage), amt);
      tot := tot + amt;
    end loop;
  else
    pct := 1; bio := null;
    for r in select * from public.corrida_saldos(h.cycle_id, null, hid, null) loop
      amt := round(r.saldo, 2);
      continue when amt = 0;
      insert into public.harvest_cost_lines(company_id, harvest_id, stage, center_id, amount)
        values (h.company_id, hid, r.stage, public.cost_stage(h.cycle_id, r.stage), amt);
      tot := tot + amt;
    end loop;
  end if;
  update public.harvests set cost = tot, cost_pct = round(pct, 6), biomass_lb = bio, valued_at = now() where id = hid;
end $$;

-- Ajuste de cierre: lo que quede en la corrida al cerrarla. Se anula al reabrir.
create or replace function public.corrida_cierre(cyid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare cy public.cycles; aid uuid; r record; tot numeric := 0; amt numeric;
begin
  select * into cy from public.cycles where id = cyid;
  if not found then return; end if;
  select id into aid from public.corrida_ajustes where cycle_id = cyid and kind = 'cierre' and status = 'activo';
  if aid is not null and exists (select 1 from public.accounting_entries where source = 'ajuste_corrida' and source_id = aid and exported_at is not null) then
    return;
  end if;
  if cy.closed_at is null then
    if aid is not null then
      update public.corrida_ajustes set status = 'anulado', voided_at = now(), void_reason = 'Corrida reabierta' where id = aid;
      perform public.accounting_build_ajuste(aid);
    end if;
    return;
  end if;
  -- Corridas con cosechas históricas: se quedan como estaban.
  if exists (select 1 from public.harvests where cycle_id = cyid and voided_at is null and legacy) then return; end if;
  if aid is null then
    insert into public.corrida_ajustes(company_id, cycle_id, kind, doc_number, date, reason)
      values (cy.company_id, cyid, 'cierre',
              (select coalesce(max(doc_number), 0) + 1 from public.corrida_ajustes where company_id = cy.company_id and kind = 'cierre'),
              cy.closed_at, 'Cierre de la corrida')
      returning id into aid;
  else
    update public.corrida_ajustes set date = cy.closed_at where id = aid;
    delete from public.corrida_ajuste_lineas where ajuste_id = aid;
  end if;
  for r in select * from public.corrida_saldos(cyid, null, null, aid) loop
    amt := round(r.saldo, 2);
    continue when amt = 0;
    insert into public.corrida_ajuste_lineas(company_id, ajuste_id, stage, center_id, amount)
      values (cy.company_id, aid, r.stage, public.cost_stage(cyid, r.stage), amt);
    tot := tot + amt;
  end loop;
  if tot = 0 and not exists (select 1 from public.corrida_ajuste_lineas where ajuste_id = aid) then
    -- Nada que ajustar: sin documento.
    delete from public.accounting_entries where source = 'ajuste_corrida' and source_id = aid and exported_at is null;
    delete from public.corrida_ajustes where id = aid;
    return;
  end if;
  update public.corrida_ajustes set amount = tot where id = aid;
  perform public.accounting_build_ajuste(aid);
end $$;

-- Vuelve a valorar las cosechas de la corrida (en orden) y rearma sus diarios y el cierre.
create or replace function public.corrida_revalorar(cyid uuid) returns int
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  for r in select id from public.harvests where cycle_id = cyid and not legacy order by date, created_at, id loop
    perform public.harvest_value(r.id);
    perform public.accounting_build_harvest(r.id);
    n := n + 1;
  end loop;
  perform public.corrida_cierre(cyid);
  return n;
end $$;

-- Reemplaza la de 0030: rearma los diarios de las cosechas no históricas con el costo ya guardado.
create or replace function public.accounting_build_cosecha(cyid uuid) returns int
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  for r in select id from public.harvests where cycle_id = cyid and not legacy order by date, created_at, id loop
    perform public.accounting_build_harvest(r.id); n := n + 1;
  end loop;
  return n;
end $$;

-- 6. Reglas y disparadores --------------------------------------------------------------------------------------

create or replace function public.harvests_rules() returns trigger
language plpgsql security definer set search_path = public as $$
declare f record;
begin
  if tg_op = 'INSERT' then new.legacy := false; end if;
  if tg_op = 'UPDATE' then
    new.legacy := old.legacy;
    if not old.legacy and exists (select 1 from public.accounting_entries where source = 'cosecha' and source_id = old.id and exported_at is not null)
       and (new.date, new.pounds, new.harvest_type, new.avg_weight_g, new.population_est, new.presentation, new.voided_at is null, new.cycle_id)
           is distinct from (old.date, old.pounds, old.harvest_type, old.avg_weight_g, old.population_est, old.presentation, old.voided_at is null, old.cycle_id) then
      raise exception 'Esta cosecha ya está en un diario exportado: no se puede cambiar ni anular' using errcode = 'P0001';
    end if;
  end if;
  if new.legacy or new.voided_at is not null then return new; end if;
  if new.harvest_type is null then
    raise exception 'Elige el tipo de cosecha: raleo o final' using errcode = 'P0001';
  end if;
  new.presentation := coalesce(new.presentation, 'entero');
  select id, date, doc_number into f from public.harvests
   where cycle_id = new.cycle_id and id <> new.id and voided_at is null and not legacy and harvest_type = 'final' limit 1;
  if found then
    if new.harvest_type = 'final' then
      raise exception 'La corrida ya tiene la cosecha final %', public.harvest_label(f.doc_number) using errcode = 'P0001';
    elsif new.date > f.date then
      raise exception 'La cosecha final fue el %: no se puede registrar un raleo después', to_char(f.date, 'DD/MM/YYYY') using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists harvests_rules on public.harvests;
create trigger harvests_rules before insert or update on public.harvests
  for each row execute function public.harvests_rules();

create or replace function public.accounting_on_harvest() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if not old.legacy then
      delete from public.accounting_entries where company_id = old.company_id and source = 'cosecha' and source_id = old.id and exported_at is null;
      perform public.corrida_revalorar(old.cycle_id);
    end if;
    return null;
  end if;
  if new.legacy then return null; end if;
  if tg_op = 'UPDATE' and new.cycle_id is distinct from old.cycle_id then perform public.corrida_revalorar(old.cycle_id); end if;
  perform public.corrida_revalorar(new.cycle_id);
  return null;
end $$;
drop trigger if exists zz_accounting_harvest on public.harvests;
create trigger zz_accounting_harvest
  after insert or delete or update of date, pounds, harvest_type, avg_weight_g, population_est, presentation, emergency, voided_at, cycle_id
  on public.harvests for each row execute function public.accounting_on_harvest();

-- Al cerrar o reabrir: ajuste de cierre (y los diarios de cosecha, como en 0030).
create or replace function public.accounting_on_cycle_close() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.closed_at is distinct from old.closed_at then
    perform public.accounting_build_cosecha(new.id);
    perform public.corrida_cierre(new.id);
  end if;
  return null;
end $$;
drop trigger if exists zz_accounting_cycle_close on public.cycles;
create trigger zz_accounting_cycle_close after update of closed_at on public.cycles
  for each row execute function public.accounting_on_cycle_close();

-- Descargo: un insumo puede ir a 40 Cosecha de una piscina sembrada (hielo, metabisulfito, gavetas de la pesca).
-- El resto, igual que en 0034.
create or replace function public.feed_issue_lines_stage_rule() returns trigger
language plpgsql security definer set search_path = public as $$
declare sown boolean; pond text; received boolean; pre boolean; closed date;
begin
  if new.cycle_id is null then return new; end if;
  select c.stocking_date is not null, p.name, c.stocking_origin = 'transferencia', p.kind = 'precriadero', c.closed_at
    into sown, pond, received, pre, closed
    from public.cycles c join public.ponds p on p.id = c.pond_id where c.id = new.cycle_id;
  if pre and closed is not null then
    raise exception 'Línea %: el pre-criadero % ya se transfirió y su lote está cerrado', new.line_no, pond using errcode = 'P0001';
  end if;
  if new.kind = 'alimento' then
    if not sown then
      raise exception 'Línea %: la piscina % aún no está sembrada; el alimento va solo a Engorde', new.line_no, pond using errcode = 'P0001';
    end if;
    new.phase_code := '30';
  elsif not sown then
    new.phase_code := '10';
  elsif new.phase_code = '20' and received then
    null;
  elsif new.phase_code = '40' and not pre then
    null;
  elsif coalesce(new.phase_code, '') not in ('10', '30') then
    new.phase_code := '30';
  end if;
  return new;
end $$;

-- 7. Mortalidad anormal (solo administración) -------------------------------------------------------------------

-- p = {date, animals, reason}. Devuelve el id del ajuste.
create or replace function public.corrida_mortalidad(cyid uuid, p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare cy public.cycles; d date := coalesce(nullif(p->>'date', '')::date, current_date); n bigint := nullif(p->>'animals', '')::bigint;
        why text := nullif(trim(p->>'reason'), ''); pop bigint; pct numeric; aid uuid; r record; amt numeric; tot numeric := 0;
begin
  select * into cy from public.cycles where id = cyid;
  if not found then raise exception 'No se encontró la corrida' using errcode = 'P0001'; end if;
  if not public.is_admin(cy.company_id) then raise exception 'Solo la administración registra mortalidad anormal' using errcode = '42501'; end if;
  if cy.stocking_date is null then raise exception 'La corrida aún no tiene siembra' using errcode = 'P0001'; end if;
  if cy.closed_at is not null then raise exception 'La corrida está cerrada' using errcode = 'P0001'; end if;
  if d > current_date + 1 then raise exception 'La fecha no puede ser futura' using errcode = 'P0001'; end if;
  if d < cy.stocking_date then raise exception 'La fecha es anterior a la siembra' using errcode = 'P0001'; end if;
  if why is null then raise exception 'Escribe el motivo (enfermedad, fuga, cosecha de emergencia…)' using errcode = 'P0001'; end if;
  if n is null or n <= 0 then raise exception 'Escribe los animales perdidos' using errcode = 'P0001'; end if;
  if exists (select 1 from public.harvests where cycle_id = cyid and voided_at is null and not legacy and harvest_type = 'final' and date <= d) then
    raise exception 'La corrida ya tiene cosecha final en esa fecha' using errcode = 'P0001';
  end if;
  pop := coalesce(public.corrida_poblacion(cyid, d, null),
                  cy.larvae_stocked - coalesce((select sum(round(pounds * 453.59237 / avg_weight_g))::bigint from public.harvests
                                                 where cycle_id = cyid and voided_at is null and date <= d and avg_weight_g > 0), 0));
  if pop is null or pop <= 0 then raise exception 'No se sabe la población de la piscina: registra un muestreo de población' using errcode = 'P0001'; end if;
  if n >= pop then raise exception 'Los animales perdidos (%) igualan o pasan la población estimada (%)', n, pop using errcode = 'P0001'; end if;
  pct := n::numeric / pop;
  insert into public.corrida_ajustes(company_id, cycle_id, kind, doc_number, date, animals, population, pct, reason)
    values (cy.company_id, cyid, 'mortalidad',
            (select coalesce(max(doc_number), 0) + 1 from public.corrida_ajustes where company_id = cy.company_id and kind = 'mortalidad'),
            d, n, pop, round(pct, 6), why)
    returning id into aid;
  for r in select * from public.corrida_saldos(cyid, d, null, aid) loop
    continue when r.stage = '40';
    amt := round(r.saldo * pct, 2);
    continue when amt = 0;
    insert into public.corrida_ajuste_lineas(company_id, ajuste_id, stage, center_id, amount)
      values (cy.company_id, aid, r.stage, public.cost_stage(cyid, r.stage), amt);
    tot := tot + amt;
  end loop;
  update public.corrida_ajustes set amount = tot where id = aid;
  perform public.accounting_build_ajuste(aid);
  perform public.corrida_revalorar(cyid);
  return aid;
end $$;

create or replace function public.corrida_ajuste_anular(aid uuid, reason text) returns void
language plpgsql security definer set search_path = public as $$
declare t public.corrida_ajustes;
begin
  select * into t from public.corrida_ajustes where id = aid;
  if not found then raise exception 'No se encontró el ajuste' using errcode = 'P0001'; end if;
  if not public.is_admin(t.company_id) then raise exception 'Solo la administración anula ajustes' using errcode = '42501'; end if;
  if t.kind <> 'mortalidad' then raise exception 'El ajuste de cierre se anula reabriendo la corrida' using errcode = 'P0001'; end if;
  if t.status = 'anulado' then return; end if;
  if nullif(trim(reason), '') is null then raise exception 'Escribe el motivo de la anulación' using errcode = 'P0001'; end if;
  if exists (select 1 from public.accounting_entries where source = 'ajuste_corrida' and source_id = aid and exported_at is not null) then
    raise exception 'El diario de este ajuste ya se exportó' using errcode = 'P0001';
  end if;
  update public.corrida_ajustes set status = 'anulado', voided_at = now(), void_reason = trim(reason) where id = aid;
  perform public.accounting_build_ajuste(aid);
  perform public.corrida_revalorar(t.cycle_id);
end $$;

-- 8. «Actualizar diarios» también arma cosechas (sin revalorar) y ajustes de corrida ----------------------------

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
  for r in select id from public.harvests where company_id = cid and date between d1 and d2 and not legacy order by date, created_at loop
    perform public.accounting_build_harvest(r.id); n := n + 1;
  end loop;
  for r in select id from public.bio_transfers where company_id = cid and date between d1 and d2 order by date, doc_number loop
    perform public.accounting_build_transfer(r.id); n := n + 1;
  end loop;
  for r in select id from public.prorrateos where company_id = cid and date between d1 and d2 order by date, doc_number loop
    perform public.accounting_build_prorrateo(r.id); n := n + 1;
  end loop;
  -- Cierres: se vuelven a calcular (puede haber llegado un costo después de cerrar).
  for r in select id from public.cycles where company_id = cid and closed_at between d1 and d2 loop
    perform public.corrida_cierre(r.id); n := n + 1;
  end loop;
  for r in select id from public.corrida_ajustes where company_id = cid and kind = 'mortalidad' and date between d1 and d2 loop
    perform public.accounting_build_ajuste(r.id); n := n + 1;
  end loop;
  return n;
end $$;

-- 9. Aviso antes de la cosecha final: prorrateos pendientes de la camaronera (solo verificar, Freddy 2026-12-11).
create or replace function public.cosecha_avisos(cyid uuid, d date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare cy record; pend int := 0; cif numeric := 0;
begin
  select y.company_id, p.farm_id into cy from public.cycles y join public.ponds p on p.id = y.pond_id where y.id = cyid;
  if not found or not public.is_admin(cy.company_id) then return '{}'::jsonb; end if;
  -- Descargos sin centro (Prorratea) aún por repartir hasta la fecha.
  begin
    execute 'select count(*) from public.prorrateo_pendientes where company_id = $1 and date <= $2' into pend using cy.company_id, d;
  exception when others then pend := 0;
  end;
  -- Lo cargado a los centros CIF 901–905 de la camaronera hasta la fecha (lo que aún no se pasó a las corridas).
  select coalesce(sum(m.amount), 0) into cif
    from public.cost_centers f
    join public.cost_centers c on c.company_id = f.company_id and c.path like f.path || '.90%'
                              and split_part(substr(c.path, length(f.path) + 2), '.', 1) between '901' and '905'
    join public.cost_movements m on m.cost_center_id = c.id
   where f.company_id = cy.company_id and f.farm_id = cy.farm_id and f.depth = (select min(depth) from public.cost_centers where farm_id = cy.farm_id)
     and m.date <= d;
  return jsonb_build_object('prorrateos_pendientes', pend, 'saldo_cif', round(cif, 2));
end $$;

revoke all on function public.corrida_saldos(uuid, date, uuid, uuid), public.corrida_poblacion(uuid, date, uuid),
  public.corrida_centro(uuid, text), public.accounting_put_entry(uuid, text, uuid, date, text, text, jsonb, text),
  public.harvest_accounts(uuid), public.accounting_build_harvest(uuid), public.accounting_build_ajuste(uuid),
  public.harvest_value(uuid), public.corrida_cierre(uuid), public.corrida_revalorar(uuid), public.accounting_build_cosecha(uuid)
  from public, anon, authenticated;
revoke all on function public.corrida_mortalidad(uuid, jsonb), public.corrida_ajuste_anular(uuid, text), public.cosecha_avisos(uuid, date) from public, anon;
grant execute on function public.corrida_mortalidad(uuid, jsonb), public.corrida_ajuste_anular(uuid, text), public.cosecha_avisos(uuid, date) to authenticated;
grant execute on function public.accounting_rebuild(uuid, date, date) to authenticated;

insert into public.schema_migrations (version, name) values ('0048', 'cosecha_costeo') on conflict (version) do nothing;
notify pgrst, 'reload schema';
