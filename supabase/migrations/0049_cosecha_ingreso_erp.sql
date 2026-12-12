-- 0049: la cosecha entra al ERP como ingreso de producción 005 (pedido de Freddy, 2026-12-12).
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0048. Se puede repetir.
--
-- Cada cosecha nueva (no histórica), ya valorada, entra sola a la bitácora del ERP (erp_inventory_sync, source
-- 'cosecha') y se envía como ingreso de bodega: cabecera saeminv + una línea saedmov, transacción 005
-- «Ingresos de producción», bodega 4 Productos terminados, producto camarón entero (001-VTA-CAM-CAM-0001) o cola
-- (001-VTA-CAM-CAM-0002) según la presentación, centro de costo .40 de la corrida, cuenta de inventario de la
-- presentación (1.1.07.01.001 / 1.1.07.01.002). Cantidad = libras de la pesca; valor = costo de la corrida que se
-- lleva la cosecha (harvests.cost). El ERP no genera el asiento del 005: el diario sigue en la app.
--
-- Una vez en el ERP, la cosecha ya no se cambia en la app y su costo queda fijo (no se vuelve a valorar). Para
-- anularla, la app la anula primero en el ERP (solo si sigue pendiente de contabilizar allá y el camarón no salió).
-- Las cosechas históricas (legacy) no se envían.
--
-- Modo propio (inventory_settings.erp_ing_mode): vista_previa por defecto, para revisar el primer ingreso con Freddy
-- antes de grabar; activo graba al registrar la cosecha; apagado no envía.

-- 1. Ajustes -----------------------------------------------------------------------------------------------------
alter table public.inventory_settings add column if not exists erp_ing_mode text not null default 'vista_previa';
alter table public.inventory_settings drop constraint if exists inventory_settings_erp_ing_mode_check;
alter table public.inventory_settings add constraint inventory_settings_erp_ing_mode_check
  check (erp_ing_mode in ('apagado', 'vista_previa', 'activo'));
alter table public.inventory_settings add column if not exists erp_ing_tran text not null default '005';
alter table public.inventory_settings drop constraint if exists inventory_settings_erp_ing_tran_check;
alter table public.inventory_settings add constraint inventory_settings_erp_ing_tran_check
  check (erp_ing_tran ~ '^[A-Z0-9]{1,5}$');
alter table public.inventory_settings add column if not exists harvest_warehouse_code text not null default '4';
alter table public.inventory_settings drop constraint if exists inventory_settings_harvest_warehouse_code_check;
alter table public.inventory_settings add constraint inventory_settings_harvest_warehouse_code_check
  check (harvest_warehouse_code ~ '^\d{1,10}$');
-- Productos del ERP que dio Freddy, si aún no hay otros.
update public.inventory_settings set harvest_item_code = '001-VTA-CAM-CAM-0001' where nullif(trim(harvest_item_code), '') is null;
update public.inventory_settings set harvest_item_code_cola = '001-VTA-CAM-CAM-0002' where nullif(trim(harvest_item_code_cola), '') is null;
grant update (erp_ing_mode, erp_ing_tran, harvest_warehouse_code, harvest_item_code, harvest_item_code_cola) on public.inventory_settings to authenticated;

-- 2. Bitácora ----------------------------------------------------------------------------------------------------
alter table public.erp_inventory_sync drop constraint if exists erp_inventory_sync_source_check;
alter table public.erp_inventory_sync add constraint erp_inventory_sync_source_check
  check (source in ('descargo', 'siembra', 'cosecha'));
alter table public.erp_inventory_sync add column if not exists harvest_id uuid unique references public.harvests(id) on delete set null;

-- Cosecha en el ERP (grabada y no anulada allá).
create or replace function public.harvest_in_erp(hid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.erp_inventory_sync
                  where harvest_id = hid and status in ('enviado', 'existia') and erp_voided_at is null)
$$;

-- Ya en el ERP: no se cambia en la app; anularla pide anularla antes allá (lo hace la app). Reactivar una cosecha
-- anulada también en el ERP no se puede (la referencia ya está usada allá): se registra de nuevo.
create or replace function public.harvests_erp_rules() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.legacy then return new; end if;
  if old.voided_at is not null and new.voided_at is null
     and exists (select 1 from public.erp_inventory_sync where harvest_id = old.id and erp_voided_at is not null) then
    raise exception 'Esta cosecha se anuló también en el ERP: no se reactiva, regístrala de nuevo' using errcode = 'P0001';
  end if;
  if not public.harvest_in_erp(old.id) then return new; end if;
  if new.voided_at is not null and old.voided_at is null then
    raise exception 'Esta cosecha está en el ERP (ingreso de producción): anúlala desde la app, que la anula primero allá' using errcode = 'P0001';
  end if;
  if (new.date, new.pounds, new.harvest_type, new.presentation, new.cycle_id, new.cost)
     is distinct from (old.date, old.pounds, old.harvest_type, old.presentation, old.cycle_id, old.cost) then
    raise exception 'Esta cosecha ya está en el ERP (ingreso de producción): la fecha, las libras, el tipo, la presentación y el costo no se cambian en la app' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists harvests_erp_rules on public.harvests;
create trigger harvests_erp_rules before update on public.harvests
  for each row execute function public.harvests_erp_rules();

-- Al quedar valorada entra a la bitácora; si se anula antes de enviarse, ya no se envía. Corre después del
-- diario (zz_accounting_harvest) y lee la fila al día (la valoración la cambia dentro de ese disparador).
create or replace function public.erp_inv_on_harvest() returns trigger
language plpgsql security definer set search_path = public as $$
declare h public.harvests;
begin
  select * into h from public.harvests where id = new.id;
  if not found or h.legacy then return null; end if;
  if h.voided_at is not null then
    update public.erp_inventory_sync
       set status = 'anulado',
           message = case when erp_voided_at is not null then 'Anulada en la app y en el ERP' else 'Se anuló en la app antes de enviarse' end
     where harvest_id = h.id and (status in ('pendiente', 'error') or erp_voided_at is not null);
    return null;
  end if;
  if h.cost is null or coalesce(h.pounds, 0) <= 0 then return null; end if;
  insert into public.erp_inventory_sync as s (company_id, source, harvest_id, created_cedula, reference)
  values (h.company_id, 'cosecha', h.id, public.erp_inv_cedula(h.company_id, coalesce(h.created_by, auth.uid())),
          'ACUIMACHALA ' || public.harvest_label(h.doc_number))
  on conflict (harvest_id) do update
     set status = case when s.status = 'anulado' and s.erp_voided_at is null then 'pendiente' else s.status end,
         created_cedula = coalesce(s.created_cedula, excluded.created_cedula);
  return null;
end $$;
drop trigger if exists zzz_erp_inv_on_harvest on public.harvests;
create trigger zzz_erp_inv_on_harvest after insert or update on public.harvests
  for each row execute function public.erp_inv_on_harvest();

-- 3. Valoración: una cosecha que ya está en el ERP no se vuelve a valorar (su costo quedó fijo allá). Igual que 0048
-- con esa condición.
create or replace function public.harvest_value(hid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare h public.harvests; pop bigint; w numeric; bio numeric; pct numeric; r record; amt numeric; tot numeric := 0;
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
  update public.harvests set cost = tot, cost_pct = round(pct, 6), biomass_lb = bio, valued_at = now() where id = hid;
end $$;

-- 4. Datos del movimiento para el agente: como 0042, y la cosecha como ingreso (tipo, transacción, valor por línea).
create or replace function public.erp_inv_payload(p_sync uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s public.erp_inventory_sync; h public.feed_issues; c record; w public.warehouses; k record; st public.inventory_settings; a record; prod text;
begin
  select * into s from public.erp_inventory_sync where id = p_sync;
  if not found or not public.is_member(s.company_id) then return null; end if;
  if s.source = 'cosecha' then
    select hv.*, p.name as pond_name, f.name as farm_name into k
      from public.harvests hv join public.cycles cy on cy.id = hv.cycle_id
      left join public.ponds p on p.id = cy.pond_id left join public.farms f on f.id = p.farm_id
     where hv.id = s.harvest_id;
    if not found then return null; end if;
    select * into st from public.inventory_settings where company_id = s.company_id;
    select * into a from public.harvest_accounts(s.company_id);
    prod := case when k.presentation = 'cola' then nullif(trim(st.harvest_item_code_cola), '') else nullif(trim(st.harvest_item_code), '') end;
    return jsonb_build_object(
      'sync_id', s.id, 'source', s.source, 'harvest_id', k.id, 'cycle_id', k.cycle_id,
      'tipo', 'ingreso',
      'transaccion', coalesce(st.erp_ing_tran, '005'),
      'documento',   public.harvest_label(k.doc_number),
      'referencia',  s.reference,
      'fecha',       to_char(k.date, 'YYYY-MM-DD'),
      'bodega',      coalesce(st.harvest_warehouse_code, '4'),
      'bodega_nombre', 'Productos terminados',
      'cedula',      s.created_cedula,
      'observacion', left('Cosecha ' || coalesce(k.harvest_type, 'final') || ' ' || public.harvest_label(k.doc_number) || ' · '
                          || coalesce(k.farm_name || ' · ', '') || coalesce(k.pond_name, '')
                          || ' · ' || to_char(k.pounds, 'FM999G999G990D00') || ' lb ' || coalesce(k.presentation, 'entero')
                          || case when k.emergency then ' · emergencia' else '' end, 255),
      'lineas', jsonb_build_array(jsonb_build_object(
        'producto', prod,
        'nombre',   case when k.presentation = 'cola' then 'Camarón cola' else 'Camarón entero' end,
        'cantidad', k.pounds,
        'total',    k.cost,
        'costo_app', case when k.pounds > 0 then round(k.cost / k.pounds, 6) end,
        'centro',   public.stage_center_code(k.cycle_id, '40'),
        'cuenta',   case when k.presentation = 'cola' then a.cola else a.entero end)));
  end if;
  if s.source = 'descargo' then
    select * into h from public.feed_issues where id = s.issue_id;
    select * into w from public.warehouses where id = h.warehouse_id;
    return jsonb_build_object(
      'sync_id', s.id, 'source', s.source, 'issue_id', h.id,
      'documento',   public.feed_issue_label(h.doc_number),
      'referencia',  s.reference,
      'fecha',       to_char(h.date, 'YYYY-MM-DD'),
      'bodega',      trim(w.erp_code),
      'bodega_nombre', w.name,
      'cedula',      s.created_cedula,
      'observacion', left(coalesce(nullif(trim(h.notes), ''), nullif(trim(h.reference), ''), 'Descargo ' || public.feed_issue_label(h.doc_number)), 255),
      'lineas', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'producto', l.item_code,
                 'nombre',   l.item_name,
                 'cantidad', l.qty,
                 'costo_app', l.unit_cost,
                 'centro',   case when l.cycle_id is not null then public.stage_center_code(l.cycle_id, l.phase_code) end,
                 'cuenta',   (public.product_account_for(h.company_id, l.item_code, 'descargo')).credit_account)
               order by l.line_no)
          from public.feed_issue_lines l where l.issue_id = h.id), '[]'::jsonb));
  end if;
  select cy.*, p.name as pond_name, f.name as farm_name into c
    from public.cycles cy left join public.ponds p on p.id = cy.pond_id left join public.farms f on f.id = p.farm_id
   where cy.id = s.cycle_id;
  if not found then return null; end if;
  select * into w from public.warehouses where id = c.larvae_warehouse_id;
  return jsonb_build_object(
    'sync_id', s.id, 'source', s.source, 'cycle_id', c.id,
    'documento',   'Siembra ' || coalesce(c.farm_name || ' · ', '') || coalesce(c.pond_name, ''),
    'referencia',  s.reference,
    'fecha',       to_char(c.stocking_date, 'YYYY-MM-DD'),
    'bodega',      trim(w.erp_code),
    'bodega_nombre', w.name,
    'cedula',      s.created_cedula,
    'observacion', left('Siembra ' || coalesce(c.farm_name || ' · ', '') || coalesce(c.pond_name, '') || coalesce(' · ' || nullif(trim(c.hatchery), ''), ''), 255),
    'lineas', jsonb_build_array(jsonb_build_object(
      'producto', c.larvae_item_code, 'nombre', c.larvae_item_name, 'cantidad', c.larvae_qty, 'costo_app', c.larvae_unit_cost,
      'centro', public.stage_center_code(c.id, '20'),
      'cuenta', (public.product_account_for(c.company_id, c.larvae_item_code, 'siembra')).credit_account)));
end $$;

-- 5. El costo del ingreso lo pone la app: no se relee el costo recalculado del ERP (0044) para las cosechas.
create or replace function public.erp_inv_cost_targets(p_company uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('sync_id', s.id, 'transaccion', coalesce(s.erp_tran, 'C001'),
                                               'num_comp', s.erp_num_comp, 'referencia', s.reference) order by s.created_at desc), '[]'::jsonb)
    from (select * from public.erp_inventory_sync x
           where x.company_id = p_company and public.is_admin(p_company) and x.source <> 'cosecha'
             and x.status in ('enviado', 'existia') and x.erp_voided_at is null
             and x.erp_num_comp is not null and x.reference is not null and x.cost_final_at is null
           order by x.created_at desc limit 500) s
$$;

-- 6. Anular una cosecha que está en el ERP: esta revisión corre antes de tocar el ERP. Devuelve la fila de la
-- bitácora a anular allá, o null si no está en el ERP (se anula como siempre).
create or replace function public.erp_inv_harvest_void_check(p_harvest uuid, p_reason text) returns uuid
language plpgsql stable security definer set search_path = public as $$
declare h public.harvests; s public.erp_inventory_sync;
begin
  select * into h from public.harvests where id = p_harvest;
  if not found or not public.is_member(h.company_id) then raise exception 'No se encontró la cosecha'; end if;
  select * into s from public.erp_inventory_sync where harvest_id = p_harvest and status in ('enviado', 'existia') and erp_voided_at is null;
  if not found then return null; end if;
  if not public.is_admin(h.company_id) then raise exception 'Solo la administración puede anular una cosecha que ya está en el ERP' using errcode = '42501'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Escribe el motivo de la anulación'; end if;
  if s.erp_num_comp is null then raise exception 'Falta el número de comprobante del ERP de esta cosecha'; end if;
  return s.id;
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.harvest_in_erp(uuid)', 'public.erp_inv_harvest_void_check(uuid, text)', 'public.erp_inv_payload(uuid)', 'public.erp_inv_cost_targets(uuid)'] loop
    execute format('revoke execute on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke execute on function %s from anon', f); end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function public.erp_inv_harvest_void_check(uuid, text) to authenticated;
    grant execute on function public.erp_inv_cost_targets(uuid) to authenticated;
  end if;
end $$;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0049', 'cosecha_ingreso_erp') on conflict (version) do nothing;
