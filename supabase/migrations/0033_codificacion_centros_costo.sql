-- 0033: codificación automática de los centros de costo (reglas de Freddy, 2026-12-07).
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0032. Se puede repetir.
--
--   1                    Empresa (cada empresa tiene su propio árbol, siempre empieza en 1)
--   1.80                 Camaronera: número de 2 dígitos que escribe el usuario al crearla
--   1.80.002             Piscina: número de 3 dígitos            «CAM 80. PISCINA 02»
--   1.80.002.2612        Corrida: año y mes de la fecha de inicio «CAM 80. PISCINA 02. CORRIDA 07-12-2026»
--   1.80.002.2612.10…90  Etapas, se crean solas con la corrida   «CAM 80. PISCINA 02. PREPARACION»
--
-- La corrida empieza al iniciar la preparación (fecha de inicio, que no se cambia); la siembra se
-- registra después en esa misma corrida. Una corrida sin costos se puede anular y sus códigos se borran.
-- Dónde va cada costo: larva solo en 20 Siembra; alimento solo en 30 Engorde; insumos del descargo en
-- 10 Preparación o 30 Engorde; 50 Cierre de corrida y 90 Ajustes autorizados solo el administrador.
-- Al final recodifica lo que ya existe (camaroneras, piscinas, corridas, etapas y diarios no exportados).

-- 1. Corrida: fecha de inicio; la siembra llega después ------------------------------------------
alter table public.cycles add column if not exists start_date date;
update public.cycles set start_date = stocking_date where start_date is null;
alter table public.cycles alter column start_date set not null;
alter table public.cycles alter column stocking_date drop not null;
alter table public.cycles alter column larvae_stocked drop not null;
alter table public.cycles drop constraint if exists cycles_sown_complete;
alter table public.cycles add constraint cycles_sown_complete check ((stocking_date is null) = (larvae_stocked is null));
alter table public.cycles drop constraint if exists cycles_stocking_after_start;
alter table public.cycles add constraint cycles_stocking_after_start check (stocking_date is null or stocking_date >= start_date);
alter table public.cycles drop constraint if exists cycles_close_after_start;
alter table public.cycles add constraint cycles_close_after_start check (closed_at is null or closed_at >= start_date);

create or replace function public.cycles_start_rules() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.start_date := coalesce(new.start_date, new.stocking_date);
    if new.start_date is null then raise exception 'Indica la fecha de inicio de la corrida' using errcode = '23502'; end if;
  elsif new.start_date is distinct from old.start_date then
    raise exception 'La fecha de inicio de la corrida no se puede cambiar. Si la corrida no tiene costos, anúlala y empieza otra.'
      using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists cycles_start_rules on public.cycles;
create trigger cycles_start_rules before insert or update on public.cycles
  for each row execute function public.cycles_start_rules();

-- 2. Camaronera: 2 dígitos ----------------------------------------------------------------------
create or replace function public.farms_code_rule() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.code := trim(new.code);
  if tg_op = 'UPDATE' and new.code = old.code then return new; end if;
  if new.code !~ '^[0-9]{2}$' then
    raise exception 'El número de la camaronera lleva 2 dígitos (por ejemplo 80)' using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' and coalesce(current_setting('acuimachala.restructure', true), '') <> '1' and exists (
       select 1 from public.cost_movements m join public.cost_centers c on c.id = m.cost_center_id
        join public.cost_centers f on f.farm_id = old.id
        where c.company_id = old.company_id and c.path like f.path || '.%') then
    raise exception 'La camaronera % ya tiene costos: su número no se puede cambiar', old.code using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists farms_code_rule on public.farms;
create trigger farms_code_rule before insert or update of code on public.farms
  for each row execute function public.farms_code_rule();

-- 3. Piscina: número de 3 dígitos (sale del nombre si no se indica) ---------------------------------
alter table public.ponds add column if not exists number int;
alter table public.ponds drop constraint if exists ponds_number_range;
alter table public.ponds add constraint ponds_number_range check (number is null or number between 1 and 999);
grant update (number) on public.ponds to authenticated;

-- Número para una piscina: el del nombre ("P02" → 2) si está libre en la camaronera; si no, el siguiente.
create or replace function public.cost_pick_pond_number(pid uuid, fid uuid, nm text) returns int
language plpgsql security definer set search_path = public as $$
declare n int := nullif(public.cost_pond_code(nm), '000')::int;
begin
  if n is null or exists (select 1 from public.ponds where farm_id is not distinct from fid and number = n and id is distinct from pid) then
    select coalesce(max(number), 0) + 1 into n from public.ponds where farm_id is not distinct from fid and id is distinct from pid;
  end if;
  return n;
end $$;

create or replace function public.ponds_number_rule() returns trigger
language plpgsql security definer set search_path = public as $$
declare old_code text;
begin
  if tg_op = 'UPDATE' and new.farm_id is not distinct from old.farm_id and new.number is not distinct from old.number then
    return new;
  end if;
  if new.number is null or (tg_op = 'UPDATE' and new.farm_id is distinct from old.farm_id and new.number is not distinct from old.number
       and exists (select 1 from public.ponds where farm_id = new.farm_id and number = new.number and id <> new.id)) then
    new.number := public.cost_pick_pond_number(new.id, new.farm_id, new.name);
  end if;
  -- Con costos, el código ya está en el ERP: no cambia (salvo que venga de «Camaronera por asignar»).
  if tg_op = 'UPDATE' and coalesce(current_setting('acuimachala.restructure', true), '') <> '1' then
    select f.code into old_code from public.farms f where f.id = old.farm_id;
    if coalesce(old_code, '00') <> '00' and exists (
         select 1 from public.cost_movements m join public.cost_centers c on c.id = m.cost_center_id
          join public.cost_centers p on p.pond_id = old.id and p.kind = 'productivo'
          where c.company_id = old.company_id and (c.id = p.id or c.path like p.path || '.%')) then
      raise exception 'La piscina % ya tiene costos: su número y su camaronera no se pueden cambiar', old.name using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists ponds_number_rule on public.ponds;
-- Después de ponds_default_farm (orden alfabético): la camaronera ya está puesta.
create trigger ponds_number_rule before insert or update of farm_id, number, name on public.ponds
  for each row execute function public.ponds_number_rule();

-- 4. Nombres y códigos ---------------------------------------------------------------------------
create or replace function public.cost_upper_plain(t text) returns text
language sql immutable as $$
  select upper(translate(t, 'áéíóúüñÁÉÍÓÚÜÑ', 'aeiouunAEIOUUN'))
$$;

-- «CAM 80. PISCINA 02»
create or replace function public.cost_pond_label(pid uuid) returns text
language sql stable security definer set search_path = public as $$
  select 'CAM ' || coalesce(f.code, '00') || '. PISCINA ' ||
         case when coalesce(p.number, 0) < 100 then lpad(coalesce(p.number, 0)::text, 2, '0') else p.number::text end
    from public.ponds p left join public.farms f on f.id = p.farm_id where p.id = pid
$$;

create or replace function public.cost_ensure_pond(pid uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare p record; farm_node uuid; node record; c text; nm text; nid uuid;
begin
  select * into p from public.ponds where id = pid;
  farm_node := public.cost_ensure_farm(coalesce(p.farm_id, public.cost_default_farm(p.company_id)));
  if p.number is null then
    update public.ponds set number = public.cost_pick_pond_number(pid, p.farm_id, p.name) where id = pid returning * into p;
  end if;
  c := lpad(p.number::text, 3, '0');
  nm := public.cost_pond_label(pid);
  select id, parent_id, code, name into node from public.cost_centers where pond_id = pid and kind = 'productivo';
  if node.id is null then
    insert into public.cost_centers(company_id, parent_id, code, name, kind, pond_id, hectares, valid_from)
      values (p.company_id, farm_node, c, nm, 'productivo', pid, p.hectares, p.created_at::date)
      returning id into nid;
  else
    nid := node.id;
    if (node.parent_id, node.code, node.name) is distinct from (farm_node, c, nm) then
      update public.cost_centers set parent_id = farm_node, code = c, name = nm where id = nid;
    end if;
  end if;
  return nid;
end $$;

create or replace function public.cost_on_pond() returns trigger
language plpgsql security definer set search_path = public as $$
declare y record;
begin
  if tg_op = 'INSERT' then perform public.cost_ensure_pond(new.id); return null; end if;
  if (new.farm_id, new.number) is distinct from (old.farm_id, old.number) then
    perform public.cost_ensure_pond(new.id);
    for y in select id from public.cycles where pond_id = new.id loop perform public.cost_ensure_cycle(y.id); end loop;
  end if;
  if new.hectares is distinct from old.hectares then
    update public.cost_centers set hectares = new.hectares where pond_id = new.id
      or parent_id in (select id from public.cost_centers where pond_id = new.id);
  end if;
  return null;
end $$;

-- Etapas de una corrida: una por fase, con nombre «CAM 80. PISCINA 02. PREPARACION».
create or replace function public.cost_ensure_stages(corrida uuid) returns void
language plpgsql security definer set search_path = public as $$
declare c record; base text;
begin
  select * into c from public.cost_centers where id = corrida;
  perform public.cost_seed_phases(c.company_id);
  base := regexp_replace(c.name, '\. CORRIDA .*$', '');
  insert into public.cost_centers(company_id, parent_id, code, name, kind, hectares, valid_from, valid_to)
    select c.company_id, c.id, ph.code, base || '. ' || public.cost_upper_plain(ph.name), 'etapa', c.hectares, c.valid_from, c.valid_to
    from public.cost_phases ph
    where ph.company_id = c.company_id
      and not exists (select 1 from public.cost_centers s where s.parent_id = c.id and s.code = ph.code)
    order by ph.sort_order;
  update public.cost_centers s set name = base || '. ' || public.cost_upper_plain(ph.name)
    from public.cost_phases ph
    where s.parent_id = c.id and s.kind = 'etapa' and ph.company_id = c.company_id and ph.code = s.code
      and s.name is distinct from base || '. ' || public.cost_upper_plain(ph.name);
end $$;

-- Corrida: código AAMM de la fecha de inicio. No puede haber dos corridas del mismo mes en una piscina.
create or replace function public.cost_ensure_cycle(cyid uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare y record; pond_node uuid; prep uuid; node record; c text; nm text; e record; d date; stage10 uuid; nid uuid;
        restructuring boolean := coalesce(current_setting('acuimachala.restructure', true), '') = '1';
begin
  select cy.*, p.hectares as pond_ha into y
    from public.cycles cy join public.ponds p on p.id = cy.pond_id where cy.id = cyid;
  pond_node := public.cost_ensure_pond(y.pond_id);
  c := to_char(y.start_date, 'YYMM');
  nm := public.cost_pond_label(y.pond_id) || '. CORRIDA ' || to_char(y.start_date, 'DD-MM-YYYY');
  select id, parent_id, code, name into node from public.cost_centers where cycle_id = cyid;
  if exists (select 1 from public.cost_centers where parent_id = pond_node and code = c and id is distinct from node.id) then
    if restructuring and node.id is not null and node.parent_id = pond_node then
      c := node.code;  -- al recodificar, la segunda corrida del mes conserva su código (Ajustes lo avisa)
    else
      raise exception 'La piscina ya tiene una corrida que empieza en %: no puede haber dos corridas en el mismo mes',
        to_char(y.start_date, 'MM/YYYY') using errcode = 'P0001';
    end if;
  end if;
  if node.id is not null then
    if (node.parent_id, node.code, node.name) is distinct from (pond_node, c, nm) then
      update public.cost_centers set parent_id = pond_node, code = c, name = nm where id = node.id;
    end if;
    perform public.cost_ensure_stages(node.id);
    return node.id;
  end if;
  insert into public.cost_centers(company_id, parent_id, code, name, kind, cycle_id, hectares, valid_from, valid_to)
    values (y.company_id, pond_node, c, nm, 'productivo', cyid, y.pond_ha, y.start_date, y.closed_at)
    returning id into nid;
  perform public.cost_ensure_stages(nid);
  if y.stocking_date is not null then
    perform public.cost_sync_source(y.company_id, 'stocking', cyid, public.cost_stage(cyid, '20'), 'LARVA', y.stocking_date,
      y.larvae_stocked / 1000.0, 'millar', y.larvae_cost, null, y.hatchery);
  end if;
  -- Preparación que quedó en la piscina (estructura anterior): pasa a la etapa 10 de la corrida.
  select id into prep from public.cost_centers where pond_id = y.pond_id and kind = 'preparacion';
  if prep is not null then
    stage10 := public.cost_stage(cyid, '10');
    d := case when public.cost_period_is_open(y.company_id, y.start_date) then y.start_date else current_date end;
    for e in select cost_element_id, sum(amount) as bal from public.cost_movements
             where cost_center_id = prep group by cost_element_id having sum(amount) <> 0 loop
      insert into public.cost_movements(company_id, cost_center_id, cost_element_id, date, amount, source_type, source_id, note)
        values (y.company_id, prep, e.cost_element_id, d, -e.bal, 'traspaso', cyid, 'Traspaso a la corrida ' || c),
               (y.company_id, coalesce(stage10, nid), e.cost_element_id, d, e.bal, 'traspaso', cyid, 'Preparación de la piscina');
    end loop;
  end if;
  return nid;
end $$;

create or replace function public.cost_on_cycle() returns trigger
language plpgsql security definer set search_path = public as $$
declare node uuid;
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.companies where id = old.company_id) then
      perform public.cost_sync_source(old.company_id, 'stocking', old.id, null, 'LARVA', old.stocking_date, null, null, 0);
    end if;
    return null;
  end if;
  if tg_op = 'INSERT' then perform public.cost_ensure_cycle(new.id); return null; end if;
  node := public.cost_ensure_cycle(new.id);
  update public.cost_centers set valid_from = new.start_date, valid_to = new.closed_at
    where (id = node or parent_id = node) and (valid_from, valid_to) is distinct from (new.start_date, new.closed_at);
  perform public.cost_sync_source(new.company_id, 'stocking', new.id,
    case when new.stocking_date is not null then public.cost_stage(new.id, '20') end, 'LARVA', new.stocking_date,
    new.larvae_stocked / 1000.0, 'millar', new.larvae_cost, null, new.hatchery);
  return null;
end $$;

-- Al cambiar el número de la camaronera o su nombre, el centro y los nombres de toda su rama lo siguen.
create or replace function public.cost_on_farm() returns trigger
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  if tg_op = 'INSERT' then perform public.cost_ensure_farm(new.id); return null; end if;
  update public.cost_centers set code = new.code, name = new.name where farm_id = new.id;
  if new.code is distinct from old.code then
    for r in select id from public.ponds where farm_id = new.id loop perform public.cost_ensure_pond(r.id); end loop;
    for r in select y.id from public.cycles y join public.ponds p on p.id = y.pond_id where p.farm_id = new.id loop
      perform public.cost_ensure_cycle(r.id);
    end loop;
  end if;
  return null;
end $$;

-- 5. Dónde va cada costo -------------------------------------------------------------------------
-- Alimento: solo 30 Engorde.
create or replace function public.cost_on_feeding() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.companies where id = old.company_id) then
      perform public.cost_sync_source(old.company_id, 'feeding', old.id, null, 'ALIM', old.date, null, null, 0);
    end if;
    return null;
  end if;
  perform public.cost_sync_source(new.company_id, 'feeding', new.id, public.cost_stage(new.cycle_id, '30'),
    'ALIM', new.date, new.kg, 'kg', case when new.voided_at is null then new.cost else 0 end,
    case when new.doc_number is not null then 'ALI-' || lpad(new.doc_number::text, 6, '0') end, new.brand);
  return null;
end $$;

create or replace function public.feedings_phase_30() returns trigger
language plpgsql as $$ begin new.phase_code := '30'; return new; end $$;
drop trigger if exists feedings_phase_30 on public.feedings;
create trigger feedings_phase_30 before insert or update of phase_code on public.feedings
  for each row execute function public.feedings_phase_30();

-- Descargo: alimento a 30 (y solo en piscinas sembradas); insumos a 10 o 30 (10 si aún no se siembra).
create or replace function public.feed_issue_lines_stage_rule() returns trigger
language plpgsql security definer set search_path = public as $$
declare sown boolean; pond text;
begin
  if new.cycle_id is null then return new; end if;
  select c.stocking_date is not null, p.name into sown, pond
    from public.cycles c join public.ponds p on p.id = c.pond_id where c.id = new.cycle_id;
  if new.kind = 'alimento' then
    if not sown then
      raise exception 'Línea %: la piscina % aún no está sembrada; el alimento va solo a Engorde', new.line_no, pond using errcode = 'P0001';
    end if;
    new.phase_code := '30';
  elsif not sown then
    new.phase_code := '10';
  elsif coalesce(new.phase_code, '') not in ('10', '30') then
    new.phase_code := '30';
  end if;
  return new;
end $$;
drop trigger if exists feed_issue_lines_stage_rule on public.feed_issue_lines;
create trigger feed_issue_lines_stage_rule before insert or update of cycle_id, phase_code, kind on public.feed_issue_lines
  for each row execute function public.feed_issue_lines_stage_rule();

-- 20 Siembra solo recibe la larva; 50 y 90 solo el administrador.
create or replace function public.cost_movements_stage_rule() returns trigger
language plpgsql security definer set search_path = public as $$
declare s record;
begin
  select c.code, c.kind, c.path into s from public.cost_centers c where c.id = new.cost_center_id;
  if s.kind <> 'etapa' then return new; end if;
  if s.code = '20' and coalesce((select code from public.cost_elements where id = new.cost_element_id), '') <> 'LARVA' then
    raise exception 'En la etapa 20 Siembra (%) solo va la larva', s.path using errcode = 'P0001';
  end if;
  if s.code in ('50', '90') and auth.uid() is not null and not public.is_admin(new.company_id) then
    raise exception 'Solo el administrador registra en %', s.path using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists cost_movements_stage_rule on public.cost_movements;
create trigger cost_movements_stage_rule before insert or update of cost_center_id, cost_element_id on public.cost_movements
  for each row execute function public.cost_movements_stage_rule();

-- 6. Anular una corrida sin costos: se borran sus códigos -------------------------------------------
create or replace function public.cycle_void(cyid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare y record; node uuid;
begin
  select * into y from public.cycles where id = cyid;
  if not found then raise exception 'No se encontró la corrida'; end if;
  if not public.is_admin(y.company_id) then
    raise exception 'Solo la administración puede anular una corrida' using errcode = '42501';
  end if;
  if y.closed_at is not null then raise exception 'La corrida ya está cerrada: no se puede anular' using errcode = 'P0001'; end if;
  if y.stocking_date is not null then raise exception 'La corrida ya está sembrada: no se puede anular' using errcode = 'P0001'; end if;
  select id into node from public.cost_centers where cycle_id = cyid;
  if exists (select 1 from public.cost_movements m join public.cost_centers c on c.id = m.cost_center_id
              where c.id = node or c.parent_id = node) then
    raise exception 'La corrida ya tiene costos: no se puede anular' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.feed_issue_lines where cycle_id = cyid) then
    raise exception 'La corrida tiene descargos de bodega (aunque sean borradores): no se puede anular' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.feedings where cycle_id = cyid) or exists (select 1 from public.harvests where cycle_id = cyid)
     or exists (select 1 from public.samplings where cycle_id = cyid) or exists (select 1 from public.water_readings where cycle_id = cyid) then
    raise exception 'La corrida tiene registros (agua, muestreos, alimento o cosecha): no se puede anular' using errcode = 'P0001';
  end if;
  delete from public.cost_centers where parent_id = node;
  delete from public.cost_centers where id = node;
  delete from public.cycles where id = cyid;
  update public.ponds set status = 'preparacion' where id = y.pond_id and status = 'activa';
end $$;
revoke execute on function public.cycle_void(uuid) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke execute on function public.cycle_void(uuid) from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then grant execute on function public.cycle_void(uuid) to authenticated; end if;
end $$;

-- 7. Lo que no siguió la regla (Ajustes › Estructura de centros de costo lo muestra) ------------------
create or replace function public.cost_coding_issues(cid uuid) returns table(kind text, detail text)
language sql stable security definer set search_path = public as $$
  select 'camaronera', format('La camaronera «%s» tiene el número %s: cámbialo a 2 dígitos.', f.name, f.code)
    from public.farms f where f.company_id = cid and f.code !~ '^[0-9]{2}$' and public.is_member(cid)
  union all
  select 'corrida', format('%s quedó con el código %s porque esa piscina ya tiene otra corrida que empieza en %s.',
                           c.name, c.path, to_char(y.start_date, 'MM/YYYY'))
    from public.cost_centers c join public.cycles y on y.id = c.cycle_id
   where c.company_id = cid and c.code <> to_char(y.start_date, 'YYMM') and public.is_member(cid)
  union all
  select 'diario', format('%s diario(s) ya exportado(s) al ERP conservan los códigos anteriores (%s…).', count(*), min(l.cost_center_code))
    from public.accounting_entries e join public.accounting_entry_lines l on l.entry_id = e.id
   where e.company_id = cid and e.exported_at is not null and l.cost_center_code is not null and public.is_admin(cid)
     and not exists (select 1 from public.cost_centers c where c.company_id = cid and coalesce(c.erp_code, c.path) = l.cost_center_code)
  having count(*) > 0
$$;
revoke execute on function public.cost_coding_issues(uuid) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke execute on function public.cost_coding_issues(uuid) from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then grant execute on function public.cost_coding_issues(uuid) to authenticated; end if;
end $$;

do $$ declare f text; begin
  foreach f in array array[
    'public.cost_pick_pond_number(uuid, uuid, text)', 'public.cost_pond_label(uuid)', 'public.cost_ensure_pond(uuid)',
    'public.cost_ensure_stages(uuid)', 'public.cost_ensure_cycle(uuid)', 'public.cost_on_cycle()', 'public.cost_on_pond()',
    'public.cost_on_farm()', 'public.cost_on_feeding()', 'public.farms_code_rule()', 'public.ponds_number_rule()',
    'public.feed_issue_lines_stage_rule()', 'public.cost_movements_stage_rule()'
  ] loop
    execute format('revoke execute on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke execute on function %s from anon', f); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke execute on function %s from authenticated', f); end if;
  end loop;
end $$;

-- 8. Recodificar lo que ya existe ------------------------------------------------------------------
do $$
declare r record; tgt text; node record;
begin
  perform set_config('acuimachala.restructure', '1', true);
  alter table public.cost_movements disable trigger cost_movements_guard;
  alter table public.cost_movements disable trigger cost_movements_stage_rule;

  for r in select id from public.companies loop perform public.cost_seed_company(r.id); end loop;

  -- Camaroneras de 1 dígito → 2 dígitos (5 → 05). Las de 3 o 4 dígitos quedan y Ajustes avisa.
  update public.farms f set code = lpad(f.code, 2, '0')
   where f.code ~ '^[0-9]$' and not exists (select 1 from public.farms g where g.company_id = f.company_id and g.code = lpad(f.code, 2, '0'));

  -- Número de cada piscina: el de su nombre, o el siguiente libre de su camaronera.
  for r in select id, farm_id, name from public.ponds where number is null order by farm_id, created_at loop
    update public.ponds set number = public.cost_pick_pond_number(r.id, r.farm_id, r.name) where id = r.id;
  end loop;

  -- Códigos provisionales para que los cambios no choquen entre hermanos.
  create temp table _old_codes on commit drop as
    select id, code from public.cost_centers where kind = 'productivo' and (pond_id is not null or cycle_id is not null);
  update public.cost_centers c set code = 'T' || substr(replace(c.id::text, '-', ''), 1, 12)
    from public.ponds p
   where c.pond_id = p.id and c.kind = 'productivo' and c.code <> lpad(p.number::text, 3, '0');
  update public.cost_centers c set code = 'T' || substr(replace(c.id::text, '-', ''), 1, 12)
    from public.cycles y
   where c.cycle_id = y.id and c.code <> to_char(y.start_date, 'YYMM');

  for r in select id from public.ponds order by company_id, created_at loop perform public.cost_ensure_pond(r.id); end loop;
  for r in select id, pond_id, start_date from public.cycles order by start_date, created_at loop
    tgt := to_char(r.start_date, 'YYMM');
    select c.id, c.code, c.parent_id into node from public.cost_centers c where c.cycle_id = r.id;
    if node.id is not null and node.code like 'T%' and exists (
         select 1 from public.cost_centers s where s.parent_id = node.parent_id and s.code = tgt and s.id <> node.id) then
      -- Segunda corrida del mismo mes: vuelve a su código anterior (o uno libre) y Ajustes lo avisa.
      update public.cost_centers set code = coalesce((select o.code from _old_codes o where o.id = node.id
                                                       and not exists (select 1 from public.cost_centers s where s.parent_id = node.parent_id and s.code = o.code)),
                                                     tgt || 'B')
       where id = node.id;
    end if;
    perform public.cost_ensure_cycle(r.id);
  end loop;

  -- El código del ERP de la estructura es su código.
  update public.cost_centers set erp_code = path
   where erp_code is distinct from path
     and (farm_id is not null or cycle_id is not null or kind = 'etapa' or (pond_id is not null and kind = 'productivo') or parent_id is null);

  -- Centros de preparación de la estructura anterior que quedaron vacíos.
  delete from public.cost_centers c
   where c.kind = 'preparacion'
     and not exists (select 1 from public.cost_movements m where m.cost_center_id = c.id)
     and not exists (select 1 from public.cost_centers h where h.parent_id = c.id)
     and not exists (select 1 from public.allocation_rules a where a.from_center_id = c.id);

  -- Costos en la etapa que no corresponde: alimento → 30; insumos de 20 o 40 → 30; otro costo en 20 → 30.
  update public.feed_issue_lines set phase_code = '30' where kind = 'alimento' and phase_code is distinct from '30';
  update public.feed_issue_lines set phase_code = '30' where kind = 'insumo' and phase_code not in ('10', '30', '50', '90');
  -- Sin marcarlo como corrección del registro (no es una edición del usuario).
  alter table public.feedings disable trigger feedings_control;
  alter table public.feedings disable trigger feedings_log;
  update public.feedings set phase_code = '30' where phase_code is distinct from '30';
  alter table public.feedings enable trigger feedings_log;
  alter table public.feedings enable trigger feedings_control;
  update public.cost_movements m set cost_center_id = public.cost_stage(c.cycle_id_of, '30')
    from (select s.id, y.cycle_id as cycle_id_of, s.code from public.cost_centers s
            join public.cost_centers y on y.id = s.parent_id where s.kind = 'etapa') c
   where m.cost_center_id = c.id
     and ((m.source_type = 'feeding' and c.code <> '30')
       or (m.source_type = 'insumo' and c.code in ('20', '40'))
       or (c.code = '20' and m.cost_element_id <> public.cost_element_id(m.company_id, 'LARVA')));

  alter table public.cost_movements enable trigger cost_movements_stage_rule;
  alter table public.cost_movements enable trigger cost_movements_guard;
  perform set_config('acuimachala.restructure', '', true);
end $$;

create unique index if not exists ponds_farm_number on public.ponds(farm_id, number) where number is not null;

-- Diarios no exportados: se vuelven a armar con los códigos nuevos.
do $$ declare r record; begin
  for r in select e.source, e.source_id from public.accounting_entries e where e.exported_at is null and e.status <> 'anulado' loop
    if r.source = 'descargo' then perform public.accounting_build_descargo(r.source_id);
    elsif r.source = 'siembra' then perform public.accounting_build_siembra(r.source_id); end if;
  end loop;
end $$;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0033', 'codificacion_centros_costo') on conflict (version) do nothing;
