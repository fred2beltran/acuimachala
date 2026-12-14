-- 0061: absorción automática de CIF (centros 901–905) al cosechar (diario de cosecha + ingreso 005 en el ERP).
--
-- Hasta 0060, harvest_value solo liquidaba los costos directos de la piscina (.10/.20/.30) y dejaba los CIF
-- prorrateados a los centros 901–905 sin absorber, haciendo que el total de ingresos 005 en el ERP fuera menor
-- al total del Activo Biológico (1.2.03.01.001).
-- Con esta migración:
-- 1. corrida_saldos ignora las líneas de stage = 'cif' (para no alterar el saldo directo de la piscina).
-- 2. farm_cif_saldos calcula el saldo pendiente de cada centro CIF (901–905) de la camaronera, restando lo ya
--    absorbido por cosechas anteriores.
-- 3. harvest_value absorbe la cuota de CIF de la piscina proporcional por hectáreas entre las corridas en cultivo
--    de su camaronera (en raleo según % de biomasa; en la última piscina abierta absorbe el 100% del remanente).
--    Así, harvests.cost y el ingreso 005 al ERP reflejan Directos + CIF, y al terminar de cosechar todas las
--    piscinas de la camaronera los centros 901–905 quedan en USD 0,00.
-- 4. accounting_build_harvest acredita 1.2.03.01.001 en los centros de la piscina (.10/.20/.30) Y en cada centro
--    CIF (901–905) absorbido, cuadrando contra el DEBE de Inventario de Camarón (.40).
-- 5. cuadre_corridas y cuadre_libro reconocen el CIF absorbido para mantener Cuadre de producción en cero.
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0060. Se puede repetir.

-- 1. corrida_saldos: solo etapas directas de la corrida (excluye stage = 'cif')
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
     where h.cycle_id = cyid and h.voided_at is null and not h.legacy and l.stage <> 'cif'
       and h.id is distinct from h_id
       and (h_id is null or (h.date, h.created_at, h.id) < (select h0.date, h0.created_at, h0.id from h0))
    union all
    select l.stage, -l.amount
      from public.corrida_ajuste_lineas l join public.corrida_ajustes a on a.id = l.ajuste_id
     where a.cycle_id = cyid and a.status = 'activo' and a.id is distinct from aj_id
       and (upto is null or a.date <= upto)
  )
  select x.stage, sum(x.amount) from x group by x.stage order by x.stage
$$;

-- 2. Saldo pendiente por centro CIF (901–905) de una camaronera hasta una fecha, descontando cosechas anteriores
create or replace function public.farm_cif_saldos(cid uuid, fid uuid, upto date, skip_hid uuid)
returns table(center_id uuid, saldo numeric)
language sql stable security definer set search_path = public as $$
  with h0 as (select date, created_at, id from public.harvests where id = skip_hid),
  cif_centers as (
    select c.id
      from public.cost_centers f
      join public.cost_centers c on c.company_id = f.company_id
       and c.path like f.path || '.90%'
       and split_part(substr(c.path, length(f.path) + 2), '.', 1) between '901' and '905'
     where f.company_id = cid and f.farm_id = fid
  ),
  x as (
    select m.cost_center_id as center_id, m.amount
      from public.cost_movements m
      join cif_centers c on c.id = m.cost_center_id
     where m.company_id = cid and (upto is null or m.date <= upto)
    union all
    select l.center_id, -l.amount
      from public.harvest_cost_lines l
      join public.harvests h on h.id = l.harvest_id
      join cif_centers c on c.id = l.center_id
     where h.company_id = cid and h.voided_at is null and not h.legacy and l.stage = 'cif'
       and h.id is distinct from skip_hid
       and (skip_hid is null or (h.date, h.created_at, h.id) < (select h0.date, h0.created_at, h0.id from h0))
       and (upto is null or h.date <= upto)
  )
  select x.center_id, round(sum(x.amount), 2) as saldo
    from x
   group by x.center_id
  having round(sum(x.amount), 2) <> 0
   order by x.center_id
$$;

-- 3. Valoración de cosecha: costos directos de la corrida + cuota de CIF (901–905) de su camaronera
create or replace function public.harvest_value(hid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  h public.harvests;
  pop bigint;
  w numeric;
  bio numeric;
  pct numeric;
  r record;
  amt numeric;
  tot numeric := 0;
  fid uuid;
  my_ha numeric;
  tot_ha numeric;
  cif_share numeric;
begin
  select * into h from public.harvests where id = hid;
  if not found or h.legacy then return; end if;
  if exists (select 1 from public.accounting_entries where source = 'cosecha' and source_id = hid and exported_at is not null) then return; end if;
  if h.voided_at is null and public.harvest_in_erp(hid) then return; end if;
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

  -- Absorción de CIF (centros 901–905 de la camaronera) proporcional por hectáreas entre las corridas activas
  select p.farm_id, coalesce(p.hectares, 1) into fid, my_ha
    from public.cycles y join public.ponds p on p.id = y.pond_id
   where y.id = h.cycle_id;

  if fid is not null then
    select coalesce(sum(coalesce(po.hectares, 1)), 0) into tot_ha
      from public.cycles y
      join public.ponds po on po.id = y.pond_id
     where y.company_id = h.company_id
       and po.farm_id = fid
       and coalesce(po.kind, 'piscina') <> 'precriadero'
       and y.stocking_date is not null
       and y.stocking_date <= h.date
       and (
         y.id = h.cycle_id
         or (
           (y.closed_at is null or y.closed_at >= h.date)
           and not exists (
             select 1 from public.harvests hf
              where hf.cycle_id = y.id and hf.voided_at is null and not hf.legacy
                and hf.harvest_type = 'final'
                and (hf.date, hf.created_at, hf.id) < (h.date, h.created_at, hid)
           )
         )
       );

    if tot_ha > 0 then
      cif_share := least(my_ha / tot_ha, 1);
      for r in select * from public.farm_cif_saldos(h.company_id, fid, h.date, hid) loop
        amt := case when h.harvest_type = 'raleo' then round(r.saldo * cif_share * pct, 2)
                    when cif_share >= 0.999999 then round(r.saldo, 2)
                    else round(r.saldo * cif_share, 2) end;
        continue when amt = 0;
        insert into public.harvest_cost_lines(company_id, harvest_id, stage, center_id, amount)
          values (h.company_id, hid, 'cif', r.center_id, amt);
        tot := tot + amt;
      end loop;
    end if;
  end if;

  update public.harvests set cost = tot, cost_pct = round(pct, 6), biomass_lb = bio, valued_at = now() where id = hid;
end $$;

-- 4. Diario de cosecha: Debe Inventario (.40) / Haber Activo Biológico en etapas de la piscina Y en centros CIF 901–905
create or replace function public.accounting_build_harvest(hid uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare h public.harvests; a record; inv text; invn text; label text; lbl text; lns jsonb; miss text;
begin
  select * into h from public.harvests where id = hid;
  if not found then return null; end if;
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

  select jsonb_build_array(jsonb_build_object('account', inv, 'name', invn, 'center', public.corrida_centro(h.cycle_id, '40'),
           'debit', greatest(coalesce(h.cost, 0), 0), 'credit', greatest(-coalesce(h.cost, 0), 0),
           'description', 'Cosecha ' || label || ' · ' || to_char(h.pounds, 'FM999G999G990D00') || ' lb'))
         || coalesce((
           select jsonb_agg(x.line order by x.ord, x.grp, x.acct)
           from (
             select 1 as ord, l.stage as grp, r.account as acct,
                    jsonb_build_object('account', r.account, 'name', r.name, 'center', public.corrida_centro(h.cycle_id, l.stage),
                      'debit', greatest(-r.amount, 0), 'credit', greatest(r.amount, 0),
                      'description', 'Costo de la corrida, etapa ' || l.stage) as line
               from public.harvest_cost_lines l,
                    lateral public.corrida_reparto(h.cycle_id, l.stage, l.amount, a.animals, a.animals_name) r
              where l.harvest_id = hid and l.stage <> 'cif'
             union all
             select 2 as ord, coalesce(c.erp_code, c.path, 'cif') as grp, a.animals as acct,
                    jsonb_build_object('account', a.animals, 'name', a.animals_name, 'center', coalesce(c.erp_code, c.path),
                      'debit', greatest(-l.amount, 0), 'credit', greatest(l.amount, 0),
                      'description', 'CIF absorbido · ' || coalesce(c.name, '901–905')) as line
               from public.harvest_cost_lines l
               left join public.cost_centers c on c.id = l.center_id
              where l.harvest_id = hid and l.stage = 'cif'
           ) x
         ), '[]')
    into lns;

  miss := case when coalesce(h.cost, 0) = 0 then 'La corrida no tiene costos cargados' end;
  return public.accounting_put_entry(h.company_id, 'cosecha', hid, h.date, lbl,
    'Cosecha ' || label || ' · ' || coalesce(h.harvest_type, 'final')
      || case when h.harvest_type = 'raleo' and h.cost_pct is not null
              then ' · ' || to_char(h.cost_pct * 100, 'FM990D00') || ' % de la biomasa' else '' end
      || ' · ' || to_char(h.pounds, 'FM999G999G990D00') || ' lb ' || coalesce(h.presentation, 'entero')
      || case when h.emergency then ' · emergencia' else '' end,
    lns, miss);
end $$;

-- 5. Cuadre por corrida: cargado incluye el CIF absorbido por las cosechas de la corrida para mantener diferencia = 0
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
  mov_raw as (
    select ce.cycle_id, coalesce(e.code, 'SIN') as elemento, sum(m.amount) as amount
      from centros ce join public.cost_movements m on m.cost_center_id = ce.center_id
      left join public.cost_elements e on e.id = m.cost_element_id
     group by ce.cycle_id, coalesce(e.code, 'SIN')
    union all
    select h.cycle_id, 'CIF' as elemento, sum(l.amount) as amount
      from public.harvests h join public.harvest_cost_lines l on l.harvest_id = h.id
     where h.cycle_id = any(p_cycles) and h.voided_at is null and not h.legacy and l.stage = 'cif'
     group by h.cycle_id
    having sum(l.amount) <> 0
  ),
  mov as (
    select cycle_id, elemento, sum(amount) as amount from mov_raw group by 1, 2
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
         coalesce((select jsonb_object_agg(elemento, round(amount, 2)) from mov where mov.cycle_id = y.id), '{}'::jsonb),
         coalesce((select sum(amount) from cos where cos.cycle_id = y.id), 0),
         coalesce((select sum(amount) from aj where aj.cycle_id = y.id and aj.kind = 'mortalidad'), 0),
         coalesce((select sum(amount) from aj where aj.cycle_id = y.id and aj.kind = 'cierre'), 0),
         coalesce((select sum(s.saldo) from public.corrida_saldos(y.id, null, null, null) s), 0),
         coalesce((select dia.saldo from dia where dia.cycle_id = y.id), 0),
         coalesce((select dia.incompletos from dia where dia.cycle_id = y.id), 0),
         coalesce((select jsonb_object_agg(cos.harvest_id, round(cos.amount, 2)) from cos where cos.cycle_id = y.id), '{}'::jsonb)
    from y
$$;

-- 6. Libro por camaronera: mueve el CIF absorbido por cosechas de indirectos (901–905) hacia corridas
create or replace function public.cuadre_libro(cid uuid, hasta date)
returns table(farm_id uuid, kind text, saldo numeric)
language sql stable security definer set search_path = public as $$
  with farms as (select f.farm_id, f.path from public.cost_centers f where f.company_id = cid and f.farm_id is not null),
  corr as (
    select k.path, p.kind from public.cost_centers k join public.cycles y on y.id = k.cycle_id join public.ponds p on p.id = y.pond_id
     where k.company_id = cid
  ),
  m as (
    select c.path, sum(mv.amount) as saldo
      from public.cost_movements mv join public.cost_centers c on c.id = mv.cost_center_id
     where mv.company_id = cid and mv.date <= hasta and public.is_admin(cid)
     group by c.path
  ),
  base as (
    select fm.farm_id,
           case when pc.kind = 'precriadero' then 'precriaderos'
                when pc.path is not null then 'corridas'
                when fm.path is not null and split_part(substr(m.path, length(fm.path) + 2), '.', 1) between '901' and '905' then 'indirectos'
                else 'otros' end as kind,
           m.saldo
      from m
      left join lateral (select corr.path, corr.kind from corr where m.path = corr.path or m.path like corr.path || '.%' limit 1) pc on true
      left join lateral (select farms.farm_id, farms.path from farms where m.path = farms.path or m.path like farms.path || '.%' limit 1) fm on true
  ),
  cif_abs as (
    select p.farm_id, sum(l.amount) as amt
      from public.harvest_cost_lines l
      join public.harvests h on h.id = l.harvest_id
      join public.cycles y on y.id = h.cycle_id
      join public.ponds p on p.id = y.pond_id
     where h.company_id = cid and h.voided_at is null and not h.legacy and l.stage = 'cif'
       and h.date <= hasta and public.is_admin(cid)
     group by p.farm_id
  ),
  comb as (
    select farm_id, kind, saldo from base
    union all
    select farm_id, 'corridas', amt from cif_abs
    union all
    select farm_id, 'indirectos', -amt from cif_abs
  )
  select farm_id, kind, round(sum(saldo), 2)
    from comb
   group by 1, 2
  having round(sum(saldo), 2) <> 0
$$;

revoke all on function public.corrida_saldos(uuid, date, uuid, uuid), public.farm_cif_saldos(uuid, uuid, date, uuid),
  public.harvest_value(uuid), public.accounting_build_harvest(uuid) from public, anon, authenticated;
revoke all on function public.cuadre_corridas(uuid[]), public.cuadre_libro(uuid, date) from public, anon;
grant execute on function public.cuadre_corridas(uuid[]), public.cuadre_libro(uuid, date) to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0061', 'cosecha_absorbe_cif') on conflict (version) do nothing;
