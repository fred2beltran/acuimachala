-- 0052: correcciones del cuadre de producción con costos (Freddy, 2026-12-14: «no deben existir diferencias»).
--
-- 1. El costo de la corrida que muestran Producción, la ficha y los indicadores sale del libro de costos. Antes se
--    sumaba aparte larva + alimento + gastos + prorrateo + transferencias y quedaban fuera los insumos de bodega y la
--    preparación (cycles_ledger_cost, igual al «Costo cargado» del cuadre).
-- 2. El diario de la cosecha, de la mortalidad anormal y del cierre acredita cada etapa en las MISMAS cuentas por las
--    que entró el costo a ese centro (por ejemplo 1.2.03.01.001 del balanceado y la larva, 1.2.03.01.002 de la
--    recepción de juveniles, o la cuenta débito que tenga un producto en Cuentas contables), en proporción a lo que
--    cada cuenta cargó al centro. Antes acreditaba todo a 1.2.03.01.001: las otras cuentas nunca se vaciaban y
--    1.2.03.01.001 quedaba descuadrada por centro. Sin cargos con cuenta en el centro, sigue en 1.2.03.01.001.
-- 3. El cuadre compara el libro con los diarios en todas esas cuentas (no solo 1.2.03.01.001), y muestra lo que el
--    libro tiene fuera de las corridas de piscina (pre-criaderos y centros sin prorratear).
-- 4. Rearma los diarios no exportados de las cosechas y ajustes de corrida, y anula los de 0030 de cosechas
--    históricas anuladas (quedaban «listos» y sumaban al inventario de camarón cosechado).
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0051. Se puede repetir.

-- 1. Costo total de la corrida desde el libro -------------------------------------------------------------------

create or replace function public.cycles_ledger_cost(p_cycles uuid[])
returns table (cycle_id uuid, total numeric)
language sql stable security definer set search_path = public as $$
  select y.id,
         coalesce((
           select sum(m.amount)
             from public.cost_centers c
             join public.cost_movements m on m.cost_center_id = c.id
            where c.company_id = y.company_id and (c.id = k.id or c.path like k.path || '.%')
         ), 0)
    from public.cycles y
    join public.cost_centers k on k.cycle_id = y.id
   where y.id = any(p_cycles)
     and public.is_member(y.company_id)
$$;

revoke all on function public.cycles_ledger_cost(uuid[]) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke execute on function public.cycles_ledger_cost(uuid[]) from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then grant execute on function public.cycles_ledger_cost(uuid[]) to authenticated; end if;
end $$;


-- 2. Reparto de una etapa por cuenta -------------------------------------------------------------------------------

-- Cuentas que cargaron costo al centro de una etapa de la corrida, con su parte (descargos, siembra, prorrateos y
-- transferencias recibidas; neto de sus reversos). No cuentan las cuentas de la cosecha ni de los ajustes.
create or replace function public.corrida_cuentas_etapa(cyid uuid, p_stage text)
returns table(account text, name text, share numeric)
language sql stable security definer set search_path = public as $$
  with a as (select * from public.harvest_accounts((select company_id from public.cycles where id = cyid))),
  x as (
    select l.account_code as account, max(l.account_name) as name, sum(l.debit - l.credit) as amt
      from public.accounting_entry_lines l
      join public.accounting_entries e on e.id = l.entry_id
     where e.company_id = (select company_id from public.cycles where id = cyid)
       and e.status <> 'anulado'
       and e.source in ('descargo', 'siembra', 'prorrateo', 'transferencia')
       and l.account_code is not null
       and l.cost_center_code = public.corrida_centro(cyid, p_stage)
       and l.account_code not in (select unnest(array[a.entero, a.cola, a.mortality, coalesce(a.close, '')]) from a)
     group by l.account_code
    having sum(l.debit - l.credit) > 0
  )
  select account, name, amt / sum(amt) over () from x
$$;

-- Reparte el monto de una etapa entre sus cuentas (los centavos van a la cuenta más grande). Sin cuentas: la de
-- animales vivos.
create or replace function public.corrida_reparto(cyid uuid, p_stage text, amt numeric, def_account text, def_name text)
returns table(account text, name text, amount numeric)
language plpgsql stable security definer set search_path = public as $$
declare r record; tot numeric := 0; big text; bign text; bigv numeric := -1; parts jsonb := '[]';
begin
  for r in select * from public.corrida_cuentas_etapa(cyid, p_stage) order by share desc, account loop
    parts := parts || jsonb_build_object('a', r.account, 'n', r.name, 'v', round(amt * r.share, 2));
    tot := tot + round(amt * r.share, 2);
    if r.share > bigv then big := r.account; bign := r.name; bigv := r.share; end if;
  end loop;
  if jsonb_array_length(parts) = 0 then
    return query select def_account, def_name, round(amt, 2);
    return;
  end if;
  return query
    select p->>'a', p->>'n', (p->>'v')::numeric + case when p->>'a' = big then round(amt, 2) - tot else 0 end
      from jsonb_array_elements(parts) p;
end $$;

-- 3. Diarios de cosecha y ajustes con el reparto por cuenta (mismo armado que 0048) ------------------------------

create or replace function public.accounting_build_harvest(hid uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare h public.harvests; a record; lbl text; label text; lns jsonb; inv text; invn text; miss text;
begin
  select * into h from public.harvests where id = hid;
  if not found then return null; end if;
  -- Histórica anulada: su diario de 0030 también se anula (antes quedaba «listo» y duplicaba el inventario).
  if h.legacy then
    if h.voided_at is not null then
      update public.accounting_entries set status = 'anulado', updated_at = now()
       where company_id = h.company_id and source = 'cosecha' and source_id = hid and exported_at is null;
    end if;
    return null;
  end if;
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
  -- Debe: inventario con el centro .40. Haber: cada etapa en las cuentas por las que entró su costo.
  select jsonb_build_array(jsonb_build_object('account', inv, 'name', invn, 'center', public.corrida_centro(h.cycle_id, '40'),
           'debit', greatest(coalesce(h.cost, 0), 0), 'credit', greatest(-coalesce(h.cost, 0), 0),
           'description', 'Cosecha ' || label || ' · ' || to_char(h.pounds, 'FM999G999G990D00') || ' lb'))
         || coalesce(jsonb_agg(jsonb_build_object('account', r.account, 'name', r.name, 'center', public.corrida_centro(h.cycle_id, l.stage),
              'debit', greatest(-r.amount, 0), 'credit', greatest(r.amount, 0),
              'description', 'Costo de la corrida, etapa ' || l.stage) order by l.stage, r.account), '[]')
    into lns
    from public.harvest_cost_lines l, lateral public.corrida_reparto(h.cycle_id, l.stage, l.amount, a.animals, a.animals_name) r
   where l.harvest_id = hid;
  miss := case when coalesce(h.cost, 0) = 0 then 'La corrida no tiene costos cargados' end;
  return public.accounting_put_entry(h.company_id, 'cosecha', hid, h.date, lbl,
    'Cosecha ' || label || ' · ' || coalesce(h.harvest_type, 'final')
      || case when h.harvest_type = 'raleo' and h.cost_pct is not null
              then ' · ' || to_char(h.cost_pct * 100, 'FM990D00') || ' % de la biomasa' else '' end
      || ' · ' || to_char(h.pounds, 'FM999G999G990D00') || ' lb ' || coalesce(h.presentation, 'entero')
      || case when h.emergency then ' · emergencia' else '' end,
    lns, miss);
end $$;

-- Al anular una cosecha histórica también se anula su diario (0048 no lo hacía).
create or replace function public.accounting_on_harvest() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    delete from public.accounting_entries where company_id = old.company_id and source = 'cosecha' and source_id = old.id and exported_at is null;
    if not old.legacy then perform public.corrida_revalorar(old.cycle_id); end if;
    return null;
  end if;
  if new.legacy then perform public.accounting_build_harvest(new.id); return null; end if;
  if tg_op = 'UPDATE' and new.cycle_id is distinct from old.cycle_id then perform public.corrida_revalorar(old.cycle_id); end if;
  perform public.corrida_revalorar(new.cycle_id);
  return null;
end $$;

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
         || coalesce(jsonb_agg(jsonb_build_object('account', r.account, 'name', r.name, 'center', public.corrida_centro(t.cycle_id, l.stage),
              'debit', greatest(-r.amount, 0), 'credit', greatest(r.amount, 0),
              'description', 'Costo de la corrida, etapa ' || l.stage) order by l.stage, r.account), '[]')
    into lns
    from public.corrida_ajuste_lineas l, lateral public.corrida_reparto(t.cycle_id, l.stage, l.amount, a.animals, a.animals_name) r
   where l.ajuste_id = aid;
  return public.accounting_put_entry(t.company_id, 'ajuste_corrida', aid, t.date, lbl, descr, lns, miss);
end $$;

-- 4. Cuadre: el saldo según los diarios suma todas las cuentas de la corrida (no las de la cosecha ni los ajustes) -

create or replace function public.cuadre_corridas(p_cycles uuid[])
returns table(cycle_id uuid, cargado numeric, por_elemento jsonb, a_cosechas numeric, mortalidad numeric, cierre numeric,
              saldo numeric, diario_saldo numeric, diarios_incompletos int, lineas_cosecha jsonb)
language sql stable security definer set search_path = public as $$
  with y as (
    select y.id, y.company_id, k.id as center_id, k.path
      from public.cycles y join public.cost_centers k on k.cycle_id = y.id
     where y.id = any(p_cycles) and public.is_admin(y.company_id)
  ),
  centros as (
    select y.id as cycle_id, c.id as center_id, coalesce(c.erp_code, c.path) as code
      from y join public.cost_centers c on c.id = y.center_id or c.path like y.path || '.%'
  ),
  mov as (
    select ce.cycle_id, e.code as elemento, sum(m.amount) as amount
      from centros ce join public.cost_movements m on m.cost_center_id = ce.center_id
      left join public.cost_elements e on e.id = m.cost_element_id
     group by ce.cycle_id, e.code
  ),
  cos as (
    select h.cycle_id, h.id as harvest_id, sum(l.amount) as amount
      from public.harvests h join public.harvest_cost_lines l on l.harvest_id = h.id
     where h.cycle_id = any(p_cycles) and h.voided_at is null and not h.legacy
     group by h.cycle_id, h.id
  ),
  aj as (
    select a.cycle_id, a.kind, sum(l.amount) as amount
      from public.corrida_ajustes a join public.corrida_ajuste_lineas l on l.ajuste_id = a.id
     where a.cycle_id = any(p_cycles) and a.status = 'activo'
     group by a.cycle_id, a.kind
  ),
  fuera as (
    select y.id as cycle_id, unnest(array[a.entero, a.cola, a.mortality, coalesce(a.close, '')]) as cuenta
      from y, lateral public.harvest_accounts(y.company_id) a
  ),
  dia as (
    select y.id as cycle_id,
           sum(l.debit - l.credit) filter (where l.account_code is not null
             and l.account_code not in (select f.cuenta from fuera f where f.cycle_id = y.id)) as saldo,
           count(distinct e.id) filter (where e.status = 'incompleto')::int as incompletos
      from y
      join public.accounting_entry_lines l on l.company_id = y.company_id
       and l.cost_center_code in (select ce.code from centros ce where ce.cycle_id = y.id)
      join public.accounting_entries e on e.id = l.entry_id and e.status <> 'anulado'
     group by y.id
  )
  select y.id,
         coalesce((select sum(amount) from mov where mov.cycle_id = y.id), 0),
         coalesce((select jsonb_object_agg(coalesce(elemento, 'SIN'), round(amount, 2)) from mov where mov.cycle_id = y.id), '{}'::jsonb),
         coalesce((select sum(amount) from cos where cos.cycle_id = y.id), 0),
         coalesce((select sum(amount) from aj where aj.cycle_id = y.id and aj.kind = 'mortalidad'), 0),
         coalesce((select sum(amount) from aj where aj.cycle_id = y.id and aj.kind = 'cierre'), 0),
         coalesce((select sum(s.saldo) from public.corrida_saldos(y.id, null, null, null) s), 0),
         coalesce((select dia.saldo from dia where dia.cycle_id = y.id), 0),
         coalesce((select dia.incompletos from dia where dia.cycle_id = y.id), 0),
         coalesce((select jsonb_object_agg(cos.harvest_id, round(cos.amount, 2)) from cos where cos.cycle_id = y.id), '{}'::jsonb)
    from y
$$;

-- 5. Lo que hay en el libro fuera de las corridas de piscina (pre-criaderos, centros CIF y de la camaronera sin
--    prorratear): con esto, corridas + fuera = todo lo cargado al libro de la empresa.
create or replace function public.cuadre_fuera_corridas(cid uuid)
returns table(code text, name text, kind text, saldo numeric)
language sql stable security definer set search_path = public as $$
  with corr as (
    select k.path, p.kind
      from public.cost_centers k join public.cycles y on y.id = k.cycle_id join public.ponds p on p.id = y.pond_id
     where k.company_id = cid
  ),
  m as (
    select c.id, coalesce(c.erp_code, c.path) as code, c.name, c.kind, c.path, sum(mv.amount) as saldo
      from public.cost_movements mv join public.cost_centers c on c.id = mv.cost_center_id
     where mv.company_id = cid and public.is_admin(cid)
     group by c.id
  )
  select case when pc.path is not null then coalesce((select coalesce(k.erp_code, k.path) from public.cost_centers k where k.company_id = cid and k.path = pc.path), m.code) else m.code end,
         case when pc.path is not null then 'Pre-criadero · ' || coalesce((select k.name from public.cost_centers k where k.company_id = cid and k.path = pc.path), m.name) else m.name end,
         case when pc.path is not null then 'precriadero' else m.kind end,
         round(sum(m.saldo), 2)
    from m
    left join lateral (select corr.path, corr.kind from corr where m.path = corr.path or m.path like corr.path || '.%' limit 1) pc on true
   where pc.path is null or pc.kind = 'precriadero'
   group by 1, 2, 3
  having round(sum(m.saldo), 2) <> 0
   order by 1
$$;

do $$ begin
  revoke all on function public.corrida_cuentas_etapa(uuid, text) from public;
  revoke all on function public.corrida_reparto(uuid, text, numeric, text, text) from public;
  revoke all on function public.cuadre_fuera_corridas(uuid) from public;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then grant execute on function public.cuadre_fuera_corridas(uuid) to authenticated; end if;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public.corrida_cuentas_etapa(uuid, text) from anon;
    revoke execute on function public.corrida_reparto(uuid, text, numeric, text, text) from anon;
  end if;
end $$;

-- 6. Rearma los diarios no exportados de las cosechas y ajustes de corrida (accounting_put_entry no toca exportados).
do $$ declare r record; begin
  for r in select id from public.harvests where not legacy or voided_at is not null order by date, created_at, id loop
    perform public.accounting_build_harvest(r.id);
  end loop;
  for r in select id from public.corrida_ajustes order by date, created_at, id loop
    perform public.accounting_build_ajuste(r.id);
  end loop;
end $$;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0052', 'cuadre_por_cuenta') on conflict (version) do nothing;
