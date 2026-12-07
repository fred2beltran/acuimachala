-- 0034: pre-criaderos (1.NN.501 a 1.NN.599) y transferencias biológicas pre-criadero → piscina.
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0033. Se puede repetir.
--
-- - Una piscina puede ser «Pre-criadero». Su número va de 501 a 599 (el pre-criadero 01 es 501) y su nombre en
--   la estructura es «CAM 12. PRE-CRIADERO 01». Tiene las mismas corridas (AAMM) y etapas que una piscina:
--   10 Preparación, 20 Siembra larva, 30 Levante / pre-engorde, 40 Transferencia (salida), 50 Cierre de lote,
--   90 Ajustes autorizados. En las piscinas (001 a 499) la etapa 20 pasa a llamarse «Siembra / recepción».
-- - Cada transferencia es Parcial (queda camarón en el pre-criadero) o Vaciado final (última pesca), adendum de
--   Freddy 2026-12-07. Parcial: se lleva saldo × juveniles transferidos ÷ población disponible (sembrada menos lo ya
--   transferido); el pre-criadero sigue abierto. Vaciado final: se lleva el 100 % del saldo que quede (la mortalidad
--   queda en el costo del juvenil), el pre-criadero queda en 0 y cerrado.
-- - Transferencia (documento TRB-000001): uno o varios pre-criaderos pasan sus juveniles a una o varias piscinas
--   de la misma camaronera (1 a 1, 1 a N y N a 1). El costo acumulado de cada pre-criadero (todo lo cargado a su
--   corrida) se reparte entre sus destinos por juveniles o por libras; el último destino lleva los centavos.
--   No se tocan los costos históricos del pre-criadero: sale por su etapa 40 y entra a la etapa 20 de la piscina.
--   El pre-criadero queda en 0 y su corrida cerrada; ya no recibe costos en 10, 20 ni 30 (solo el prorrateo de los
--   días anteriores, que se pasa solo a las piscinas destino). La piscina queda sembrada con los juveniles.
-- - Diario: Debe cuenta de recepción de juveniles con el centro de la etapa 20 de la piscina / Haber cuenta de
--   liquidación y transferencia biológica con el centro de la etapa 40 del pre-criadero. Las cuentas se configuran
--   en Administración › Cuentas contables; sin ellas el diario queda incompleto.
-- - Anular: solo si ninguna piscina destino tiene cosecha ni está cerrada y el diario no se exportó.
-- - Logística de la transferencia (hielo, oxígeno…): por descargo de bodega a la etapa 20 de la piscina que recibió.
-- - Prorrateo: nueva base «días de corrida»; un pre-criadero transferido cuenta solo los días antes de la transferencia.

-- 1. Tipo de piscina y numeración ------------------------------------------------------------------
alter table public.ponds add column if not exists kind text not null default 'piscina';
alter table public.ponds drop constraint if exists ponds_kind_check;
alter table public.ponds add constraint ponds_kind_check check (kind in ('piscina', 'precriadero'));
grant update (kind) on public.ponds to authenticated;

-- Número libre para una piscina o pre-criadero: el del nombre si está libre; si no, el siguiente de su rango.
create or replace function public.cost_pick_pond_number(pid uuid, fid uuid, nm text, k text) returns int
language plpgsql security definer set search_path = public as $$
declare
  lo int := case when k = 'precriadero' then 501 else 1 end;
  hi int := case when k = 'precriadero' then 599 else 499 end;
  n int := nullif(public.cost_pond_code(nm), '000')::int;
begin
  if k = 'precriadero' and n between 1 and 99 then n := 500 + n; end if;
  if n is null or n not between lo and hi
     or exists (select 1 from public.ponds where farm_id is not distinct from fid and number = n and id is distinct from pid) then
    select coalesce(max(number), lo - 1) + 1 into n from public.ponds
     where farm_id is not distinct from fid and id is distinct from pid and number between lo and hi;
  end if;
  if n > hi then raise exception 'No quedan números libres para % en esta camaronera', case when k = 'precriadero' then 'pre-criaderos' else 'piscinas' end
    using errcode = 'P0001'; end if;
  return n;
end $$;

create or replace function public.cost_pick_pond_number(pid uuid, fid uuid, nm text) returns int
language sql security definer set search_path = public as $$
  select public.cost_pick_pond_number(pid, fid, nm, coalesce((select kind from public.ponds where id = pid), 'piscina'))
$$;

create or replace function public.ponds_number_rule() returns trigger
language plpgsql security definer set search_path = public as $$
declare old_code text; k text := coalesce(new.kind, 'piscina');
begin
  if tg_op = 'UPDATE' and new.kind is distinct from old.kind then
    if exists (select 1 from public.cycles where pond_id = old.id) then
      raise exception 'La piscina % ya tiene corridas: no puede cambiar de tipo', old.name using errcode = 'P0001';
    end if;
    if new.number is not distinct from old.number then new.number := null; end if;
  end if;
  if tg_op = 'UPDATE' and new.farm_id is not distinct from old.farm_id and new.number is not distinct from old.number
     and new.kind is not distinct from old.kind then
    return new;
  end if;
  -- Pre-criadero: se escribe 1 a 99 y queda 501 a 599.
  if k = 'precriadero' and new.number between 1 and 99 then new.number := 500 + new.number; end if;
  if new.number is not null and (tg_op = 'INSERT' or new.number is distinct from old.number or new.kind is distinct from old.kind) then
    if k = 'precriadero' and new.number not between 501 and 599 then
      raise exception 'El pre-criadero lleva número 01 a 99 (código 501 a 599)' using errcode = '23514';
    elsif k = 'piscina' and new.number not between 1 and 499 then
      raise exception 'Las piscinas van del 001 al 499; del 501 al 599 son pre-criaderos' using errcode = '23514';
    end if;
  end if;
  if new.number is null or (tg_op = 'UPDATE' and new.farm_id is distinct from old.farm_id and new.number is not distinct from old.number
       and exists (select 1 from public.ponds where farm_id = new.farm_id and number = new.number and id <> new.id)) then
    new.number := public.cost_pick_pond_number(new.id, new.farm_id, new.name, k);
  end if;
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
create trigger ponds_number_rule before insert or update of farm_id, number, name, kind on public.ponds
  for each row execute function public.ponds_number_rule();

-- «CAM 12. PISCINA 02» o «CAM 12. PRE-CRIADERO 01»
create or replace function public.cost_pond_label(pid uuid) returns text
language sql stable security definer set search_path = public as $$
  select 'CAM ' || coalesce(f.code, '00') || '. ' ||
         case when p.kind = 'precriadero'
              then 'PRE-CRIADERO ' || lpad((coalesce(p.number, 500) - 500)::text, 2, '0')
              else 'PISCINA ' || case when coalesce(p.number, 0) < 100 then lpad(coalesce(p.number, 0)::text, 2, '0') else p.number::text end end
    from public.ponds p left join public.farms f on f.id = p.farm_id where p.id = pid
$$;

-- Nombre de la etapa según el tipo: el pre-criadero levanta y transfiere; la piscina siembra o recibe.
create or replace function public.cost_stage_label(k text, code text, phase_name text) returns text
language sql immutable as $$
  select case
    when k = 'precriadero' and code = '20' then 'SIEMBRA LARVA'
    when k = 'precriadero' and code = '30' then 'LEVANTE / PRE-ENGORDE'
    when k = 'precriadero' and code = '40' then 'TRANSFERENCIA (SALIDA)'
    when k = 'precriadero' and code = '50' then 'CIERRE DE LOTE'
    when k = 'piscina' and code = '20' then 'SIEMBRA / RECEPCION'
    else public.cost_upper_plain(phase_name) end
$$;

create or replace function public.cost_ensure_stages(corrida uuid) returns void
language plpgsql security definer set search_path = public as $$
declare c record; base text; k text;
begin
  select * into c from public.cost_centers where id = corrida;
  perform public.cost_seed_phases(c.company_id);
  select coalesce(p.kind, 'piscina') into k from public.cycles y join public.ponds p on p.id = y.pond_id where y.id = c.cycle_id;
  k := coalesce(k, 'piscina');
  base := regexp_replace(c.name, '\. (LOTE/)?CORRIDA .*$', '');
  insert into public.cost_centers(company_id, parent_id, code, name, kind, hectares, valid_from, valid_to)
    select c.company_id, c.id, ph.code, base || '. ' || public.cost_stage_label(k, ph.code, ph.name), 'etapa', c.hectares, c.valid_from, c.valid_to
    from public.cost_phases ph
    where ph.company_id = c.company_id
      and not exists (select 1 from public.cost_centers s where s.parent_id = c.id and s.code = ph.code)
    order by ph.sort_order;
  update public.cost_centers s set name = base || '. ' || public.cost_stage_label(k, ph.code, ph.name)
    from public.cost_phases ph
    where s.parent_id = c.id and s.kind = 'etapa' and ph.company_id = c.company_id and ph.code = s.code
      and s.name is distinct from base || '. ' || public.cost_stage_label(k, ph.code, ph.name);
end $$;

-- Corrida: código AAMM de la fecha de inicio. No puede haber dos corridas del mismo mes en una piscina.
create or replace function public.cost_ensure_cycle(cyid uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare y record; pond_node uuid; prep uuid; node record; c text; nm text; e record; d date; stage10 uuid; nid uuid;
        restructuring boolean := coalesce(current_setting('acuimachala.restructure', true), '') = '1';
begin
  select cy.*, p.hectares as pond_ha, p.kind as pond_kind into y
    from public.cycles cy join public.ponds p on p.id = cy.pond_id where cy.id = cyid;
  pond_node := public.cost_ensure_pond(y.pond_id);
  c := to_char(y.start_date, 'YYMM');
  -- Pre-criadero: «CAM 12. PRE-CRIADERO 01. LOTE/CORRIDA 12-2026» (Freddy, 2026-12-07); piscina: «… CORRIDA dd-mm-aaaa».
  nm := public.cost_pond_label(y.pond_id) || case when y.pond_kind = 'precriadero'
          then '. LOTE/CORRIDA ' || to_char(y.start_date, 'MM-YYYY') else '. CORRIDA ' || to_char(y.start_date, 'DD-MM-YYYY') end;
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


-- 2. Cómo se sembró una corrida: larva (siembra directa) o juveniles transferidos -------------------
alter table public.cycles add column if not exists stocking_origin text not null default 'larva';
alter table public.cycles drop constraint if exists cycles_stocking_origin_check;
alter table public.cycles add constraint cycles_stocking_origin_check check (stocking_origin in ('larva', 'transferencia'));
-- Piscina que recibió juveniles: siembra original de la larva en el pre-criadero (los días de cultivo cuentan desde
-- ahí, decisión de Freddy); stocking_date es la fecha desde la que están en la piscina.
alter table public.cycles add column if not exists origin_stocking_date date;

-- 3. Transferencias ----------------------------------------------------------------------------------
create table if not exists public.bio_transfers (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies(id) on delete cascade,
  farm_id     uuid references public.farms(id) on delete set null,
  doc_number  int  not null,
  date        date not null,
  basis       text not null default 'juveniles' check (basis in ('juveniles', 'libras')),
  is_final    boolean not null default true,   -- vaciado final: se lleva todo el saldo y cierra el pre-criadero
  notes       text,
  status      text not null default 'confirmada' check (status in ('confirmada', 'anulada')),
  created_by  uuid references auth.users(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now(),
  voided_at   timestamptz,
  voided_by   uuid references auth.users(id) on delete set null,
  void_reason text,
  unique (company_id, doc_number)
);
create index if not exists bio_transfers_date on public.bio_transfers(company_id, date desc);
alter table public.bio_transfers add column if not exists is_final boolean not null default true;

create table if not exists public.bio_transfer_lines (
  id              uuid primary key default gen_random_uuid(),
  transfer_id     uuid not null references public.bio_transfers(id) on delete cascade,
  company_id      uuid not null references public.companies(id) on delete cascade,
  line_no         int  not null,
  origin_cycle_id uuid not null references public.cycles(id),
  dest_cycle_id   uuid not null references public.cycles(id),
  juveniles       int  not null check (juveniles > 0),
  pounds          numeric(14,2) check (pounds is null or pounds >= 0),
  share_pct       numeric(9,6) not null default 0 check (share_pct >= 0 and share_pct <= 100),
  base_cost       numeric(14,2) not null default 0,     -- lo repartido al transferir
  cost            numeric(14,2) not null default 0,     -- base_cost + ajustes por costos que llegaron después
  check (origin_cycle_id <> dest_cycle_id),
  unique (transfer_id, line_no)
);
create index if not exists bio_transfer_lines_origin on public.bio_transfer_lines(origin_cycle_id);
create index if not exists bio_transfer_lines_dest on public.bio_transfer_lines(dest_cycle_id);

alter table public.bio_transfers      enable row level security;
alter table public.bio_transfer_lines enable row level security;
drop policy if exists bio_transfers_select on public.bio_transfers;
drop policy if exists bio_transfer_lines_select on public.bio_transfer_lines;
create policy bio_transfers_select on public.bio_transfers for select using (public.is_member(company_id));
create policy bio_transfer_lines_select on public.bio_transfer_lines for select using (public.is_member(company_id));
-- Se crean y anulan solo con las funciones de abajo.
grant select on public.bio_transfers, public.bio_transfer_lines to authenticated;

-- Libro de costos: nueva fuente y elemento «juveniles de pre-cría».
alter table public.cost_movements drop constraint if exists cost_movements_source_type_check;
alter table public.cost_movements add constraint cost_movements_source_type_check
  check (source_type in ('feeding', 'stocking', 'expense', 'manual', 'allocation', 'traspaso', 'insumo', 'transferencia'));

create or replace function public.cost_juvenile_element(cid uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare eid uuid;
begin
  select id into eid from public.cost_elements where company_id = cid and code = 'JUVEN';
  if eid is null then
    insert into public.cost_elements(company_id, code, name, behavior, sort_order)
      values (cid, 'JUVEN', 'Juveniles de pre-cría', 'directo', 15)
    on conflict (company_id, code) do nothing;
    select id into eid from public.cost_elements where company_id = cid and code = 'JUVEN';
  end if;
  return eid;
end $$;
do $$ declare r record; begin
  for r in select id from public.companies loop perform public.cost_juvenile_element(r.id); end loop;
end $$;

-- Cuentas del diario de transferencia (Administración › Cuentas contables).
alter table public.inventory_settings add column if not exists transfer_debit_account  text;
alter table public.inventory_settings add column if not exists transfer_debit_name     text;
alter table public.inventory_settings add column if not exists transfer_credit_account text;
alter table public.inventory_settings add column if not exists transfer_credit_name    text;
-- Cuentas sugeridas (no existen aún en el plan de cuentas; Freddy, 2026-12-07): se pueden cambiar en Cuentas contables.
update public.inventory_settings set
  transfer_debit_account = coalesce(transfer_debit_account, '1.2.03.01.002'),
  transfer_debit_name    = coalesce(transfer_debit_name, 'RECEPCION DE JUVENILES'),
  transfer_credit_account = coalesce(transfer_credit_account, '1.2.03.01.003'),
  transfer_credit_name    = coalesce(transfer_credit_name, 'LIQUIDACION Y TRANSFERENCIA BIOLOGICA')
 where transfer_debit_account is null or transfer_credit_account is null;
alter table public.inventory_settings alter column transfer_debit_account set default '1.2.03.01.002';
alter table public.inventory_settings alter column transfer_debit_name set default 'RECEPCION DE JUVENILES';
alter table public.inventory_settings alter column transfer_credit_account set default '1.2.03.01.003';
alter table public.inventory_settings alter column transfer_credit_name set default 'LIQUIDACION Y TRANSFERENCIA BIOLOGICA';

alter table public.accounting_entries drop constraint if exists accounting_entries_source_check;
alter table public.accounting_entries add constraint accounting_entries_source_check
  check (source in ('descargo', 'siembra', 'cosecha', 'transferencia'));

-- 4. Dónde va cada costo (con pre-criaderos) ---------------------------------------------------------
-- ¿La corrida es de un pre-criadero?
create or replace function public.cycle_is_precria(cyid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select p.kind = 'precriadero' from public.cycles y join public.ponds p on p.id = y.pond_id where y.id = cyid), false)
$$;

-- Descargo: además de lo de 0033, un insumo puede ir a 20 en una piscina que recibió juveniles (logística).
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
  elsif coalesce(new.phase_code, '') not in ('10', '30') then
    new.phase_code := '30';
  end if;
  return new;
end $$;

-- 20: larva, juveniles transferidos y, en la piscina que los recibió, insumos de logística.
-- 40 del pre-criadero: solo la transferencia. 50 y 90: solo el administrador.
create or replace function public.cost_movements_stage_rule() returns trigger
language plpgsql security definer set search_path = public as $$
declare s record; ecode text;
begin
  select c.code, c.kind, c.path, y.cycle_id, coalesce(p.kind, 'piscina') as pkind, cy.stocking_origin
    into s
    from public.cost_centers c
    left join public.cost_centers y on y.id = c.parent_id
    left join public.cycles cy on cy.id = y.cycle_id
    left join public.ponds p on p.id = cy.pond_id
   where c.id = new.cost_center_id;
  if s.kind <> 'etapa' then return new; end if;
  ecode := coalesce((select code from public.cost_elements where id = new.cost_element_id), '');
  if s.code = '20' and not (ecode = 'LARVA'
       or (new.source_type = 'transferencia' and s.pkind = 'piscina')
       or (new.source_type = 'insumo' and s.pkind = 'piscina' and s.stocking_origin = 'transferencia')) then
    raise exception 'En la etapa 20 Siembra (%) solo va la larva o los juveniles transferidos', s.path using errcode = 'P0001';
  end if;
  if s.code = '40' and s.pkind = 'precriadero' and new.source_type <> 'transferencia' then
    raise exception 'En la etapa 40 Transferencia (%) solo va la salida de juveniles', s.path using errcode = 'P0001';
  end if;
  if s.code in ('50', '90') and auth.uid() is not null and not public.is_admin(new.company_id) then
    raise exception 'Solo el administrador registra en %', s.path using errcode = '42501';
  end if;
  return new;
end $$;

-- Pre-criadero transferido (corrida cerrada): no recibe más costos en 10, 20 ni 30. Sí el prorrateo de los
-- días anteriores (que se pasa solo a los destinos) y lo que hace la propia transferencia.
create or replace function public.cost_movements_precria_lock() returns trigger
language plpgsql security definer set search_path = public as $$
declare r record; cc uuid := case when tg_op = 'DELETE' then old.cost_center_id else new.cost_center_id end;
        src text := case when tg_op = 'DELETE' then old.source_type else new.source_type end;
begin
  if src in ('allocation', 'transferencia', 'traspaso') then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'DELETE' and not exists (select 1 from public.companies where id = old.company_id) then return old; end if;
  select s.code, s.path, cy.closed_at into r
    from public.cost_centers s join public.cost_centers y on y.id = s.parent_id
    join public.cycles cy on cy.id = y.cycle_id join public.ponds p on p.id = cy.pond_id
   where s.id = cc and s.kind = 'etapa' and p.kind = 'precriadero';
  if r.closed_at is not null and r.code in ('10', '20', '30') then
    raise exception 'El pre-criadero ya se transfirió y su lote está cerrado: no recibe costos en % (anula la transferencia si hace falta)', r.path
      using errcode = 'P0001';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
drop trigger if exists cost_movements_precria_lock on public.cost_movements;
create trigger cost_movements_precria_lock before insert or update or delete on public.cost_movements
  for each row execute function public.cost_movements_precria_lock();

-- 5. Transferir ----------------------------------------------------------------------------------------
-- Reparte un monto por pesos: centavos exactos, el último lleva la diferencia.
create or replace function public.split_by_weight(total numeric, weights numeric[]) returns numeric[]
language plpgsql immutable as $$
declare n int := coalesce(array_length(weights, 1), 0); w numeric := 0; acc numeric := 0; out numeric[] := '{}'; i int; amt numeric;
begin
  for i in 1..n loop w := w + weights[i]; end loop;
  for i in 1..n loop
    amt := case when i = n then round(total, 2) - acc when w = 0 then 0 else round(total * weights[i] / w, 2) end;
    acc := acc + amt; out := out || amt;
  end loop;
  return out;
end $$;

-- Diario de una transferencia.
create or replace function public.accounting_build_transfer(tid uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare t record; s record; eid uuid; ex timestamptz; td numeric; tc numeric; miss text; label text;
begin
  select * into t from public.bio_transfers where id = tid;
  if not found then return null; end if;
  select id, exported_at into eid, ex from public.accounting_entries where company_id = t.company_id and source = 'transferencia' and source_id = tid;
  if ex is not null then return eid; end if;
  if t.status = 'anulada' then
    update public.accounting_entries set status = 'anulado', updated_at = now() where id = eid;
    return eid;
  end if;
  label := 'TRB-' || lpad(t.doc_number::text, 6, '0');
  if eid is null then
    insert into public.accounting_entries(company_id, source, source_id, date, doc, description)
      values (t.company_id, 'transferencia', tid, t.date, label, 'Transferencia biológica ' || label) returning id into eid;
  else
    update public.accounting_entries set date = t.date, doc = label, description = 'Transferencia biológica ' || label, updated_at = now() where id = eid;
    delete from public.accounting_entry_lines where entry_id = eid;
  end if;
  select nullif(trim(transfer_debit_account), '') as da, transfer_debit_name as dn,
         nullif(trim(transfer_credit_account), '') as ca, transfer_credit_name as cn
    into s from public.inventory_settings where company_id = t.company_id;
  if not found then  -- sin configuración de bodega: las cuentas sugeridas
    select '1.2.03.01.002' as da, 'RECEPCION DE JUVENILES' as dn, '1.2.03.01.003' as ca, 'LIQUIDACION Y TRANSFERENCIA BIOLOGICA' as cn into s;
  end if;
  insert into public.accounting_entry_lines(entry_id, company_id, line_no, account_code, account_name, cost_center_code, debit, credit, description)
  select eid, t.company_id, row_number() over (order by side, center), acct, nm, center,
         case when side = 1 then amt else 0 end, case when side = 2 then amt else 0 end, descr
  from (
    select 1 as side, s.da as acct, s.dn as nm, public.stage_center_code(l.dest_cycle_id, '20') as center, sum(l.cost) as amt,
           'Recepción de juveniles · ' || string_agg(distinct public.cost_pond_label(po.pond_id), ', ') as descr
      from public.bio_transfer_lines l join public.cycles po on po.id = l.origin_cycle_id
     where l.transfer_id = tid group by l.dest_cycle_id
    union all
    select 2, s.ca, s.cn, public.stage_center_code(l.origin_cycle_id, '40'), sum(l.cost),
           'Transferencia biológica · ' || string_agg(distinct public.cost_pond_label(pd.pond_id), ', ')
      from public.bio_transfer_lines l join public.cycles pd on pd.id = l.dest_cycle_id
     where l.transfer_id = tid group by l.origin_cycle_id
  ) x where amt <> 0;
  miss := concat_ws(', ', case when s.da is null then 'recepción de juveniles' end, case when s.ca is null then 'liquidación y transferencia biológica' end);
  select coalesce(sum(debit), 0), coalesce(sum(credit), 0) into td, tc from public.accounting_entry_lines where entry_id = eid;
  update public.accounting_entries set total_debit = td, total_credit = tc,
    missing = case when miss <> '' then 'Sin cuentas contables de transferencia: ' || miss when td = 0 then 'Sin valor' end,
    status = case when miss = '' and td > 0 and td = tc then 'listo' else 'incompleto' end,
    updated_at = now()
  where id = eid;
  return eid;
end $$;

-- Lleva a 0 lo que quede en la corrida de cada pre-criadero de la transferencia (por ejemplo, el prorrateo de
-- indirectos que llega a fin de mes por los días anteriores), con la misma participación de cada destino.
-- Repetible: borra sus ajustes anteriores (los de períodos abiertos) y vuelve a calcular. Los ajustes llevan
-- como source_id la línea de la transferencia.
create or replace function public.bio_transfer_settle(tid uuid) returns int
language plpgsql security definer set search_path = public as $$
declare t record; o record; bal numeric; amts numeric[]; ids uuid[]; dests uuid[]; shares numeric[]; i int; n int := 0; eid uuid; d date;
begin
  select * into t from public.bio_transfers where id = tid;
  -- Solo el vaciado final deja el pre-criadero en 0; tras una parcial el saldo sigue en el pre-criadero.
  if not found or t.status <> 'confirmada' or not t.is_final then return 0; end if;
  eid := public.cost_juvenile_element(t.company_id);
  delete from public.cost_movements m using public.bio_transfer_lines l
   where l.transfer_id = tid and m.source_type = 'transferencia' and m.source_id = l.id
     and public.cost_period_is_open(m.company_id, m.period);
  update public.bio_transfer_lines l set cost = l.base_cost + coalesce((
      select sum(m.amount) from public.cost_movements m
       where m.source_type = 'transferencia' and m.source_id = l.id and m.cost_center_id = public.cost_stage(l.dest_cycle_id, '20')), 0)
   where l.transfer_id = tid;
  d := case when public.cost_period_is_open(t.company_id, t.date) then t.date else current_date end;
  for o in select distinct origin_cycle_id from public.bio_transfer_lines where transfer_id = tid loop
    bal := round(public.cycle_accumulated_cost(o.origin_cycle_id), 2);
    if bal = 0 then continue; end if;
    select array_agg(id order by line_no), array_agg(dest_cycle_id order by line_no), array_agg(share_pct order by line_no)
      into ids, dests, shares from public.bio_transfer_lines where transfer_id = tid and origin_cycle_id = o.origin_cycle_id;
    amts := public.split_by_weight(bal, shares);
    for i in 1..array_length(ids, 1) loop
      continue when amts[i] = 0;
      insert into public.cost_movements(company_id, cost_center_id, cost_element_id, date, amount, source_type, source_id, note)
        values (t.company_id, public.cost_stage(o.origin_cycle_id, '40'), eid, d, -amts[i], 'transferencia', ids[i], 'Ajuste de transferencia (costo llegado después)'),
               (t.company_id, public.cost_stage(dests[i], '20'), eid, d, amts[i], 'transferencia', ids[i], 'Ajuste de juveniles de ' || public.cost_pond_label((select pond_id from public.cycles where id = o.origin_cycle_id)));
      update public.bio_transfer_lines set cost = cost + amts[i] where id = ids[i];
      n := n + 1;
    end loop;
  end loop;
  perform public.accounting_build_transfer(tid);
  return n;
end $$;

-- Juveniles ya transferidos de un pre-criadero (transferencias confirmadas).
create or replace function public.bio_transferred_juveniles(cyid uuid) returns bigint
language sql stable security definer set search_path = public as $$
  select coalesce(sum(l.juveniles), 0)::bigint from public.bio_transfer_lines l join public.bio_transfers t on t.id = l.transfer_id
   where l.origin_cycle_id = cyid and t.status = 'confirmada'
$$;

-- Crea una transferencia: p = {company_id, date, basis, is_final ('juveniles'|'libras'), notes,
--   lines: [{origin_cycle_id, dest_cycle_id, juveniles, pounds}]}. Todo o nada. Devuelve {id, doc_number}.
create or replace function public.bio_transfer_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  cid uuid := (p->>'company_id')::uuid;
  d date := (p->>'date')::date;
  b text := coalesce(nullif(p->>'basis', ''), 'juveniles');
  fin boolean := p->>'is_final';
  avail bigint; moved bigint;
  tid uuid; doc int; farm uuid; r record; o record; x record; ln int := 0;
  total numeric; w numeric[]; amts numeric[]; ids uuid[]; i int; eid uuid; wsum numeric; acc numeric;
begin
  if cid is null or not public.is_admin(cid) then
    raise exception 'Solo la administración registra transferencias' using errcode = '42501';
  end if;
  if d is null then raise exception 'Indica la fecha de la transferencia' using errcode = 'P0001'; end if;
  if d > current_date then raise exception 'La fecha no puede ser futura' using errcode = 'P0001'; end if;
  if not public.cost_period_is_open(cid, d) then
    raise exception 'El período % está cerrado', to_char(d, 'MM/YYYY') using errcode = 'P0001';
  end if;
  if b not in ('juveniles', 'libras') then raise exception 'Base de reparto no válida' using errcode = 'P0001'; end if;
  if fin is null then raise exception 'Indica si es transferencia parcial o vaciado final' using errcode = 'P0001'; end if;
  if jsonb_typeof(p->'lines') <> 'array' or jsonb_array_length(p->'lines') = 0 then
    raise exception 'Agrega al menos un destino' using errcode = 'P0001';
  end if;

  drop table if exists _trl;
  create temp table _trl on commit drop as
    select row_number() over () as line_no, l.origin_cycle_id, l.dest_cycle_id, l.juveniles, l.pounds
      from jsonb_to_recordset(p->'lines') as l(origin_cycle_id uuid, dest_cycle_id uuid, juveniles numeric, pounds numeric);

  for r in select * from _trl loop
    if r.origin_cycle_id is null or r.dest_cycle_id is null then
      raise exception 'Línea %: elige el pre-criadero y la piscina', r.line_no using errcode = 'P0001'; end if;
    if coalesce(r.juveniles, 0) <= 0 or r.juveniles <> trunc(r.juveniles) then
      raise exception 'Línea %: escribe los juveniles (número entero mayor que 0)', r.line_no using errcode = 'P0001'; end if;
    if r.pounds is not null and r.pounds < 0 then raise exception 'Línea %: las libras no pueden ser negativas', r.line_no using errcode = 'P0001'; end if;
    if b = 'libras' and coalesce(r.pounds, 0) <= 0 then
      raise exception 'Línea %: con reparto por libras, escribe las libras', r.line_no using errcode = 'P0001'; end if;
  end loop;
  if exists (select 1 from _trl group by origin_cycle_id, dest_cycle_id having count(*) > 1) then
    raise exception 'Un mismo pre-criadero y piscina aparecen dos veces' using errcode = 'P0001'; end if;

  -- Pre-criaderos de origen: corrida abierta y sembrada antes de la fecha.
  for o in select distinct t.origin_cycle_id as id, y.company_id, y.closed_at, y.stocking_date, po.kind, po.name, po.farm_id
             from _trl t join public.cycles y on y.id = t.origin_cycle_id join public.ponds po on po.id = y.pond_id loop
    if o.company_id <> cid then raise exception 'La corrida de origen es de otra empresa' using errcode = '42501'; end if;
    if o.kind <> 'precriadero' then raise exception '% no es un pre-criadero', o.name using errcode = 'P0001'; end if;
    if o.closed_at is not null then raise exception 'El pre-criadero % ya está cerrado o transferido', o.name using errcode = 'P0001'; end if;
    if o.stocking_date is null or o.stocking_date > d then
      raise exception 'El pre-criadero % no está sembrado a esa fecha', o.name using errcode = 'P0001'; end if;
    if farm is null then farm := o.farm_id; elsif farm is distinct from o.farm_id then
      raise exception 'La transferencia es dentro de una misma camaronera' using errcode = 'P0001'; end if;
  end loop;
  if exists (select 1 from _trl where origin_cycle_id in (select dest_cycle_id from _trl)) then
    raise exception 'Un pre-criadero no puede ser origen y destino a la vez' using errcode = 'P0001'; end if;
  -- Piscinas destino: corrida abierta iniciada antes de la fecha, sin sembrar con larva y sin cosechas.
  for x in select distinct t.dest_cycle_id as id, y.company_id, y.closed_at, y.start_date, y.stocking_date, y.stocking_origin, po.kind, po.name, po.farm_id
             from _trl t join public.cycles y on y.id = t.dest_cycle_id join public.ponds po on po.id = y.pond_id loop
    if x.company_id <> cid then raise exception 'La corrida destino es de otra empresa' using errcode = '42501'; end if;
    if x.kind <> 'piscina' then raise exception 'El destino % no es una piscina de engorde', x.name using errcode = 'P0001'; end if;
    if x.closed_at is not null then raise exception 'La corrida de la piscina % está cerrada', x.name using errcode = 'P0001'; end if;
    if x.start_date > d then raise exception 'La corrida de la piscina % empieza después de la transferencia', x.name using errcode = 'P0001'; end if;
    if x.stocking_date is not null and x.stocking_origin <> 'transferencia' then
      raise exception 'La piscina % ya se sembró con larva', x.name using errcode = 'P0001'; end if;
    if exists (select 1 from public.harvests h where h.cycle_id = x.id and h.voided_at is null) then
      raise exception 'La piscina % ya tiene cosecha', x.name using errcode = 'P0001'; end if;
    if x.farm_id is distinct from farm then raise exception 'La transferencia es dentro de una misma camaronera' using errcode = 'P0001'; end if;
  end loop;

  doc := public.next_doc_number(cid, 'bio_transfers');
  -- Parcial: no puede llevarse toda la población disponible (eso es el vaciado final).
  if not fin then
    for o in select t.origin_cycle_id as id, sum(t.juveniles) as juv, y.larvae_stocked, po.name
               from _trl t join public.cycles y on y.id = t.origin_cycle_id join public.ponds po on po.id = y.pond_id
              group by t.origin_cycle_id, y.larvae_stocked, po.name loop
      avail := o.larvae_stocked - public.bio_transferred_juveniles(o.id);
      if o.juv >= avail then
        raise exception 'El pre-criadero % tiene % juveniles disponibles: si pasan todos, márcala como vaciado final', o.name, greatest(avail, 0)
          using errcode = 'P0001'; end if;
    end loop;
  end if;

  insert into public.bio_transfers(company_id, farm_id, doc_number, date, basis, is_final, notes)
    values (cid, farm, doc, d, b, fin, nullif(trim(p->>'notes'), '')) returning id into tid;
  insert into public.bio_transfer_lines(transfer_id, company_id, line_no, origin_cycle_id, dest_cycle_id, juveniles, pounds)
    select tid, cid, line_no, origin_cycle_id, dest_cycle_id, juveniles::int, pounds from _trl;

  eid := public.cost_juvenile_element(cid);
  for o in select distinct origin_cycle_id as id from _trl loop
    total := round(public.cycle_accumulated_cost(o.id), 2);
    if not fin and total > 0 then
      -- Parcial: saldo × juveniles transferidos ÷ población disponible antes de esta transferencia.
      select sum(juveniles) into moved from public.bio_transfer_lines where transfer_id = tid and origin_cycle_id = o.id;
      avail := (select larvae_stocked from public.cycles where id = o.id)
               - (public.bio_transferred_juveniles(o.id) - moved);
      total := round(total * moved / avail, 2);
    end if;
    if total < 0 then
      raise exception 'El pre-criadero % tiene saldo negativo (USD %): revisa sus costos', public.cost_pond_label((select pond_id from public.cycles where id = o.id)), total
        using errcode = 'P0001'; end if;
    select array_agg(id order by line_no), array_agg(case when b = 'libras' then pounds else juveniles end order by line_no)
      into ids, w from public.bio_transfer_lines where transfer_id = tid and origin_cycle_id = o.id;
    amts := public.split_by_weight(total, w);
    -- Participación: suma 100,000000; el último lleva el redondeo.
    select sum(v) into wsum from unnest(w) v; acc := 0;
    for i in 1..array_length(ids, 1) loop
      update public.bio_transfer_lines set cost = amts[i], base_cost = amts[i],
        share_pct = case when i = array_length(ids, 1) then 100 - acc else round(100 * w[i] / wsum, 6) end
       where id = ids[i];
      acc := acc + round(100 * w[i] / wsum, 6);
    end loop;
  end loop;

  -- Sale de la etapa 40 del pre-criadero y entra a la etapa 20 de la piscina.
  for r in select l.*, po.pond_id as opond, pd.pond_id as dpond
             from public.bio_transfer_lines l join public.cycles po on po.id = l.origin_cycle_id join public.cycles pd on pd.id = l.dest_cycle_id
            where l.transfer_id = tid order by l.line_no loop
    if r.cost <> 0 then
      insert into public.cost_movements(company_id, cost_center_id, cost_element_id, date, qty, unit, amount, source_type, source_id, document_ref, note)
        values (cid, public.cost_stage(r.origin_cycle_id, '40'), eid, d, -r.juveniles / 1000.0, 'millar', -r.cost, 'transferencia', tid,
                'TRB-' || lpad(doc::text, 6, '0'), 'Transferencia a ' || public.cost_pond_label(r.dpond)),
               (cid, public.cost_stage(r.dest_cycle_id, '20'), eid, d, r.juveniles / 1000.0, 'millar', r.cost, 'transferencia', tid,
                'TRB-' || lpad(doc::text, 6, '0'), 'Juveniles de ' || public.cost_pond_label(r.opond));
    end if;
  end loop;

  -- Vaciado final: el pre-criadero queda cerrado (CERRADA). Siempre: la piscina queda sembrada con lo recibido.
  if fin then
    update public.cycles set closed_at = d where id in (select origin_cycle_id from _trl);
    update public.ponds set status = 'preparacion'
     where id in (select pond_id from public.cycles where id in (select origin_cycle_id from _trl)) and status = 'activa';
  end if;
  perform public.bio_transfer_restock(dest_cycle_id) from (select distinct dest_cycle_id from _trl) z;

  perform public.accounting_build_transfer(tid);
  return jsonb_build_object('id', tid, 'doc_number', doc);
end $$;

-- Siembra de una piscina según las transferencias confirmadas que recibió.
create or replace function public.bio_transfer_restock(cyid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare juv bigint; lbs numeric; first date; orig date; y record;
begin
  select * into y from public.cycles where id = cyid;
  select sum(l.juveniles), sum(l.pounds), min(t.date), min(o.stocking_date) into juv, lbs, first, orig
    from public.bio_transfer_lines l join public.bio_transfers t on t.id = l.transfer_id
    join public.cycles o on o.id = l.origin_cycle_id
   where l.dest_cycle_id = cyid and t.status = 'confirmada';
  if coalesce(juv, 0) = 0 then
    if y.stocking_origin = 'transferencia' then
      update public.cycles set stocking_date = null, larvae_stocked = null, stocking_weight_g = 0, stocking_origin = 'larva', origin_stocking_date = null where id = cyid;
      update public.ponds set status = 'preparacion' where id = y.pond_id and status = 'activa';
    end if;
    return;
  end if;
  update public.cycles set stocking_date = first, larvae_stocked = juv, stocking_origin = 'transferencia', origin_stocking_date = orig,
         stocking_weight_g = case when coalesce(lbs, 0) > 0 then round(lbs * 453.59237 / juv, 3) else 0 end
   where id = cyid;
  update public.ponds set status = 'activa' where id = y.pond_id;
end $$;

-- Anular: si ninguna piscina destino tiene cosecha ni está cerrada y el diario no se exportó.
create or replace function public.bio_transfer_void(tid uuid, reason text default null) returns void
language plpgsql security definer set search_path = public as $$
declare t record; x record;
begin
  select * into t from public.bio_transfers where id = tid;
  if not found then raise exception 'No se encontró la transferencia'; end if;
  if not public.is_admin(t.company_id) then raise exception 'Solo la administración anula transferencias' using errcode = '42501'; end if;
  if t.status = 'anulada' then return; end if;
  if exists (select 1 from public.accounting_entries where company_id = t.company_id and source = 'transferencia' and source_id = tid and exported_at is not null) then
    raise exception 'El diario de esta transferencia ya se exportó al ERP: no se puede anular' using errcode = 'P0001'; end if;
  for x in select distinct y.id, y.closed_at, po.name from public.bio_transfer_lines l join public.cycles y on y.id = l.dest_cycle_id
             join public.ponds po on po.id = y.pond_id where l.transfer_id = tid loop
    if x.closed_at is not null then raise exception 'La piscina % ya cerró su corrida: no se puede anular', x.name using errcode = 'P0001'; end if;
    if exists (select 1 from public.harvests where cycle_id = x.id and voided_at is null) then
      raise exception 'La piscina % ya tiene cosecha: no se puede anular', x.name using errcode = 'P0001'; end if;
  end loop;
  for x in select distinct y.id, y.pond_id, po.name from public.bio_transfer_lines l join public.cycles y on y.id = l.origin_cycle_id
             join public.ponds po on po.id = y.pond_id where l.transfer_id = tid loop
    -- Las parciales se calculan sobre las anteriores: se anula de la última hacia atrás.
    if exists (select 1 from public.bio_transfer_lines l2 join public.bio_transfers t2 on t2.id = l2.transfer_id
                where l2.origin_cycle_id = x.id and t2.status = 'confirmada' and t2.id <> tid
                  and (t2.date, t2.doc_number) > (t.date, t.doc_number)) then
      raise exception 'El pre-criadero % tiene una transferencia posterior: anula primero esa', x.name using errcode = 'P0001'; end if;
    if t.is_final and exists (select 1 from public.cycles where pond_id = x.pond_id and closed_at is null and id <> x.id) then
      raise exception 'El pre-criadero % ya empezó otra corrida: no se puede anular', x.name using errcode = 'P0001'; end if;
  end loop;

  delete from public.cost_movements where source_type = 'transferencia'
     and (source_id = tid or source_id in (select id from public.bio_transfer_lines where transfer_id = tid));
  update public.bio_transfers set status = 'anulada', voided_at = now(), voided_by = auth.uid(), void_reason = nullif(trim(reason), '') where id = tid;
  if t.is_final then
    update public.cycles set closed_at = null where id in (select origin_cycle_id from public.bio_transfer_lines where transfer_id = tid);
    update public.ponds set status = 'activa'
     where id in (select y.pond_id from public.cycles y where y.id in (select origin_cycle_id from public.bio_transfer_lines where transfer_id = tid));
  end if;
  for x in select distinct l.dest_cycle_id as id, po.name from public.bio_transfer_lines l join public.cycles y on y.id = l.dest_cycle_id
             join public.ponds po on po.id = y.pond_id where l.transfer_id = tid loop
    if not exists (select 1 from public.bio_transfer_lines l2 join public.bio_transfers t2 on t2.id = l2.transfer_id
                    where l2.dest_cycle_id = x.id and t2.status = 'confirmada')
       and (exists (select 1 from public.samplings where cycle_id = x.id and voided_at is null)
         or exists (select 1 from public.feed_issue_lines fl join public.feed_issues fi on fi.id = fl.issue_id
                     where fl.cycle_id = x.id and fl.kind = 'alimento' and fi.status <> 'anulado')) then
      raise exception 'La piscina % ya tiene alimento o muestreos con estos juveniles: anula esos registros primero', x.name using errcode = 'P0001';
    end if;
    perform public.bio_transfer_restock(x.id);
  end loop;
  perform public.accounting_build_transfer(tid);
end $$;

revoke all on function public.bio_transfer_create(jsonb) from public;
revoke all on function public.bio_transfer_void(uuid, text) from public;
revoke all on function public.bio_transfer_settle(uuid) from public;
revoke all on function public.bio_transfer_restock(uuid) from public;
revoke all on function public.accounting_build_transfer(uuid) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke execute on function public.bio_transfer_create(jsonb) from anon;
    revoke execute on function public.bio_transfer_void(uuid, text) from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function public.bio_transfer_create(jsonb) to authenticated;
    grant execute on function public.bio_transfer_void(uuid, text) to authenticated;
  end if;
end $$;

-- Costo neto de transferencias de varias corridas (+ recibido, − enviado): el costo de la corrida en los
-- indicadores. Al sumar la camaronera, lo enviado y lo recibido se anulan y no se cuenta dos veces.
create or replace function public.cycles_transfer_cost(p_cycles uuid[])
returns table (cycle_id uuid, total numeric)
language sql stable security definer set search_path = public as $$
  select k.cycle_id, coalesce(sum(m.amount), 0)
    from public.cost_centers k
    join public.cost_centers c on c.company_id = k.company_id and c.parent_id = k.id
    join public.cost_movements m on m.cost_center_id = c.id and m.source_type = 'transferencia'
   where k.cycle_id = any(p_cycles) and public.is_member(k.company_id)
   group by k.cycle_id
$$;
grant execute on function public.cycles_transfer_cost(uuid[]) to authenticated;

-- 6. Prorrateo: base «días de corrida» y el pre-criadero transferido solo hasta el día anterior ---------
alter table public.allocation_rules drop constraint if exists allocation_rules_basis_check;
alter table public.allocation_rules add constraint allocation_rules_basis_check
  check (basis in ('hectareas', 'hectareas_dia', 'dias', 'kg_alimento', 'muestreos', 'fijo'));

-- Último día que cuenta una corrida en el mes: el pre-criadero transferido, hasta el día anterior a la transferencia.
create or replace function public.alloc_last_day(cyid uuid, closed date, per_end date) returns date
language sql stable security definer set search_path = public as $$
  select least(per_end, coalesce(closed - case when exists (
           select 1 from public.bio_transfer_lines l join public.bio_transfers t on t.id = l.transfer_id
            where l.origin_cycle_id = cyid and t.status = 'confirmada' and t.is_final) then 1 else 0 end, per_end))
$$;

create or replace function public.run_allocation(cid uuid, p date) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  per date := public.cost_period(p);
  per_end date := (public.cost_period(p) + interval '1 month - 1 day')::date;
  run uuid; r record; e record; t record; old_run record;
  total_w numeric; n int; i int; acc numeric; amt numeric; warns text[] := '{}';
begin
  if not public.is_admin(cid) then raise exception 'Solo el administrador puede correr el prorrateo'; end if;
  if not public.cost_period_is_open(cid, per) then
    raise exception 'El período % está cerrado', to_char(per, 'MM/YYYY') using errcode = 'P0001';
  end if;
  for old_run in select id from public.allocation_runs where company_id = cid and period = per and status = 'aplicado' loop
    perform public.reverse_allocation(old_run.id);
  end loop;
  insert into public.allocation_runs(company_id, period) values (cid, per) returning id into run;
  create temp table if not exists _alloc_targets (center_id uuid, w numeric) on commit drop;

  for r in select ar.*, fc.path as from_path from public.allocation_rules ar
           join public.cost_centers fc on fc.id = ar.from_center_id
           where ar.company_id = cid and ar.valid_from <= per_end and (ar.valid_to is null or ar.valid_to >= per)
           order by ar.step_order, ar.created_at loop
    truncate _alloc_targets;
    if r.basis = 'fijo' then
      insert into _alloc_targets
        select c.id, s.value::numeric from jsonb_each_text(r.fixed_shares) s
        join public.cost_centers c on c.id = s.key::uuid and c.company_id = cid
        where c.kind <> 'agrupador' and not exists (select 1 from public.cost_centers h where h.parent_id = c.id);
    else
      insert into _alloc_targets
        select st.id,
          case r.basis
            when 'hectareas' then coalesce(c.hectares, 0)
            when 'hectareas_dia' then coalesce(c.hectares, 0) *
              (public.alloc_last_day(y.id, y.closed_at, per_end) - greatest(per, y.stocking_date) + 1)
            when 'dias' then (public.alloc_last_day(y.id, y.closed_at, per_end) - greatest(per, y.stocking_date) + 1)
            when 'kg_alimento' then (select coalesce(sum(f.kg), 0) from public.feedings f
                                     where f.cycle_id = y.id and f.date between per and per_end)
            when 'muestreos' then (select count(*) from public.samplings s
                                   where s.cycle_id = y.id and s.date between per and per_end)
          end
        from public.cost_centers c
        join public.cycles y on y.id = c.cycle_id
        join public.cost_centers st on st.parent_id = c.id and st.kind = 'etapa' and st.code = r.target_stage
        where c.company_id = cid
          and (r.scope_path is null or c.path = r.scope_path or c.path like r.scope_path || '.%')
          and y.stocking_date <= per_end and (y.closed_at is null or y.closed_at >= per);
    end if;
    delete from _alloc_targets where center_id = r.from_center_id or coalesce(w, 0) <= 0;
    select coalesce(sum(w), 0), count(*) into total_w, n from _alloc_targets;

    for e in select m.cost_element_id, sum(m.amount) as bal from public.cost_movements m
             where m.cost_center_id = r.from_center_id and m.period = per
             group by m.cost_element_id having sum(m.amount) <> 0 loop
      if n = 0 then
        warns := warns || format('%s: sin corridas activas con base %s en el período; el costo quedó en %s', r.name, r.basis, r.from_path);
        exit;
      end if;
      insert into public.cost_movements(company_id, cost_center_id, cost_element_id, date, amount, source_type, source_id, allocation_run_id, note)
        values (cid, r.from_center_id, e.cost_element_id, per_end, -e.bal, 'allocation', r.id, run, 'Prorrateo: ' || r.name);
      acc := 0; i := 0;
      for t in select * from _alloc_targets order by w, center_id loop
        i := i + 1;
        amt := case when i = n then e.bal - acc else round(e.bal * t.w / total_w, 2) end;
        acc := acc + amt;
        if amt <> 0 then
          insert into public.cost_movements(company_id, cost_center_id, cost_element_id, date, amount, source_type, source_id, allocation_run_id, note)
            values (cid, t.center_id, e.cost_element_id, per_end, amt, 'allocation', r.id, run, 'Prorrateo desde ' || r.from_path);
        end if;
      end loop;
    end loop;
  end loop;
  update public.allocation_runs set warnings = warns where id = run;
  return run;
end $$;

-- Al terminar o reversar un prorrateo, los pre-criaderos transferidos vuelven a quedar en 0.
create or replace function public.bio_transfer_settle_company() returns trigger
language plpgsql security definer set search_path = public as $$
declare t record;
begin
  for t in select id from public.bio_transfers where company_id = new.company_id and status = 'confirmada'
             and date <= (new.period + interval '1 month - 1 day')::date order by date, doc_number loop
    perform public.bio_transfer_settle(t.id);
  end loop;
  return null;
end $$;
drop trigger if exists bio_transfer_settle_on_allocation on public.allocation_runs;
create trigger bio_transfer_settle_on_allocation after update of warnings, status on public.allocation_runs
  for each row execute function public.bio_transfer_settle_company();

-- «Actualizar diarios» también arma los de transferencias.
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
  return n;
end $$;
grant execute on function public.accounting_rebuild(uuid, date, date) to authenticated;

-- 7. Nombres de etapas al día en las corridas que ya existen ---------------------------------------------
do $$ declare r record; begin
  -- Como al recodificar (0033): una segunda corrida del mismo mes conserva su código.
  perform set_config('acuimachala.restructure', '1', true);
  for r in select cycle_id from public.cost_centers where cycle_id is not null loop perform public.cost_ensure_cycle(r.cycle_id); end loop;
  perform set_config('acuimachala.restructure', '', true);
end $$;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0034', 'precriaderos_transferencias') on conflict (version) do nothing;
