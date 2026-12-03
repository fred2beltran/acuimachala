-- 0011: registros de producción numerados, más completos, editables y con historial.
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0010. No borra datos:
-- numera los registros que ya existen por orden de creación.
--
-- - Cada registro recibe un número correlativo por empresa y tipo (ALI-000001, MUE-000001…).
--   Lo pone la base al guardar; no se puede cambiar ni repetir.
-- - Los registros no se borran: se anulan con un motivo. Un registro anulado no cuenta en
--   los indicadores ni en Costos, pero su número queda (la numeración no tiene huecos).
-- - Cada edición o anulación queda en record_history (quién, cuándo, antes y después).
-- - Quien registró puede corregir su registro durante 2 días; la administración, siempre.

-- -------------------------------------------------------------------------------------
-- Campos nuevos
-- -------------------------------------------------------------------------------------
alter table public.feedings
  add column if not exists bags         numeric(8,2),
  add column if not exists feed_type    text,
  add column if not exists protein_pct  numeric(4,1),
  add column if not exists rations      int,
  add column if not exists method       text,
  add column if not exists warehouse_doc text,
  add column if not exists notes        text;

alter table public.water_readings
  add column if not exists secchi_cm       numeric(5,1),
  add column if not exists ammonia_mg_l    numeric(6,3),
  add column if not exists nitrite_mg_l    numeric(6,3),
  add column if not exists alkalinity_mg_l numeric(6,1),
  add column if not exists notes           text;

alter table public.samplings
  add column if not exists molting_pct  numeric(5,1),
  add column if not exists full_gut_pct numeric(5,1);

alter table public.harvests
  add column if not exists harvest_type    text,
  add column if not exists presentation    text,
  add column if not exists remission_guide text,
  add column if not exists notes           text,
  add column if not exists created_by      uuid references auth.users(id) default auth.uid();

alter table public.expenses
  add column if not exists supplier       text,
  add column if not exists invoice_number text,
  add column if not exists quantity       numeric(12,3),
  add column if not exists unit           text,
  add column if not exists created_by     uuid references auth.users(id) default auth.uid();

-- Control: número, edición y anulación (las cinco tablas).
do $$ declare t text; begin
  foreach t in array array['feedings','water_readings','samplings','harvests','expenses'] loop
    execute format('alter table public.%I
      add column if not exists doc_number  int,
      add column if not exists updated_at  timestamptz,
      add column if not exists updated_by  uuid references auth.users(id) on delete set null,
      add column if not exists voided_at   timestamptz,
      add column if not exists voided_by   uuid references auth.users(id) on delete set null,
      add column if not exists void_reason text', t);
  end loop;
end $$;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'feedings_detalle') then
    alter table public.feedings add constraint feedings_detalle check (
      (bags is null or bags > 0)
      and (protein_pct is null or protein_pct between 10 and 60)
      and (rations is null or rations between 1 and 24)
      and (method is null or method in ('voleo','bandejas','automatico','mixto'))
    ) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'water_detalle') then
    alter table public.water_readings add constraint water_detalle check (
      (secchi_cm is null or secchi_cm between 0 and 300)
      and (ammonia_mg_l is null or ammonia_mg_l between 0 and 50)
      and (nitrite_mg_l is null or nitrite_mg_l between 0 and 50)
      and (alkalinity_mg_l is null or alkalinity_mg_l between 0 and 1000)
    ) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'samplings_detalle') then
    alter table public.samplings add constraint samplings_detalle check (
      (molting_pct is null or molting_pct between 0 and 100)
      and (full_gut_pct is null or full_gut_pct between 0 and 100)
    ) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'harvests_detalle') then
    alter table public.harvests add constraint harvests_detalle check (
      (harvest_type is null or harvest_type in ('raleo','final'))
      and (presentation is null or presentation in ('entero','cola'))
    ) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'void_con_motivo_expenses') then
    alter table public.feedings       add constraint void_con_motivo_feedings check (voided_at is null or coalesce(trim(void_reason), '') <> '') not valid;
    alter table public.water_readings add constraint void_con_motivo_water    check (voided_at is null or coalesce(trim(void_reason), '') <> '') not valid;
    alter table public.samplings      add constraint void_con_motivo_samplings check (voided_at is null or coalesce(trim(void_reason), '') <> '') not valid;
    alter table public.harvests       add constraint void_con_motivo_harvests check (voided_at is null or coalesce(trim(void_reason), '') <> '') not valid;
    alter table public.expenses       add constraint void_con_motivo_expenses check (voided_at is null or coalesce(trim(void_reason), '') <> '') not valid;
  end if;
end $$;

-- -------------------------------------------------------------------------------------
-- Numeración correlativa por empresa y tipo
-- -------------------------------------------------------------------------------------
create table if not exists public.doc_counters (
  company_id  uuid not null references public.companies(id) on delete cascade,
  kind        text not null,
  last_number int  not null default 0,
  primary key (company_id, kind)
);
alter table public.doc_counters enable row level security;
-- Sin políticas: solo la función de abajo (security definer) lo toca.

create or replace function public.next_doc_number(cid uuid, k text) returns int
language sql security definer set search_path = public as $$
  insert into public.doc_counters(company_id, kind, last_number) values (cid, k, 1)
  on conflict (company_id, kind) do update set last_number = public.doc_counters.last_number + 1
  returning last_number
$$;
revoke all on function public.next_doc_number(uuid, text) from public, authenticated;

-- Numerar lo existente (por empresa, en orden de creación) y dejar los contadores al día.
do $$ declare t text; begin
  foreach t in array array['feedings','water_readings','samplings','harvests','expenses'] loop
    execute format($q$
      update public.%1$I x set doc_number = n.rn
        from (select id, row_number() over (partition by company_id order by created_at, id) rn
                from public.%1$I where doc_number is null) n
        where x.id = n.id;
      insert into public.doc_counters(company_id, kind, last_number)
        select company_id, %1$L, max(doc_number) from public.%1$I group by company_id
      on conflict (company_id, kind) do update set last_number = greatest(public.doc_counters.last_number, excluded.last_number);
    $q$, t);
    execute format('create unique index if not exists %1$s_doc_number_idx on public.%1$I(company_id, doc_number)', t);
  end loop;
end $$;

-- Antes de guardar: número nuevo al insertar; al editar, el número, la empresa,
-- el ciclo y el autor no cambian, y se anota quién y cuándo.
create or replace function public.record_control() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.doc_number := public.next_doc_number(new.company_id, tg_table_name);
    new.updated_at := null; new.updated_by := null;
    new.voided_at := null; new.voided_by := null; new.void_reason := null;
    return new;
  end if;
  new.doc_number := old.doc_number;
  new.company_id := old.company_id;
  new.cycle_id := old.cycle_id;
  new.created_at := old.created_at;
  new.created_by := old.created_by;
  new.updated_at := now();
  new.updated_by := auth.uid();
  if new.voided_at is not null and old.voided_at is not null then
    new.voided_at := old.voided_at; new.voided_by := old.voided_by;
  elsif new.voided_at is not null and old.voided_at is null then
    new.voided_at := now(); new.voided_by := auth.uid();
  elsif old.voided_at is not null and new.voided_at is null and not public.is_admin(old.company_id) then
    raise exception 'Solo la administración puede reactivar un registro anulado' using errcode = '42501';
  end if;
  return new;
end $$;

-- Historial de cambios.
create table if not exists public.record_history (
  id          bigint generated always as identity primary key,
  company_id  uuid not null references public.companies(id) on delete cascade,
  table_name  text not null,
  record_id   uuid not null,
  doc_number  int,
  action      text not null check (action in ('editar','anular','reactivar')),
  changed_by  uuid references auth.users(id) on delete set null default auth.uid(),
  changed_at  timestamptz not null default now(),
  old_data    jsonb,
  new_data    jsonb
);
create index if not exists record_history_record_idx on public.record_history(record_id, changed_at desc);
alter table public.record_history enable row level security;
drop policy if exists record_history_select on public.record_history;
create policy record_history_select on public.record_history for select using (public.is_member(company_id));
grant select on public.record_history to authenticated;

create or replace function public.record_log() returns trigger
language plpgsql security definer set search_path = public as $$
declare o jsonb := to_jsonb(old); n jsonb := to_jsonb(new); k text; od jsonb := '{}'; nd jsonb := '{}';
begin
  -- Solo los campos que cambiaron (sin los de control).
  for k in select jsonb_object_keys(n) loop
    if k in ('updated_at','updated_by','voided_by') then continue; end if;
    if o->k is distinct from n->k then od := od || jsonb_build_object(k, o->k); nd := nd || jsonb_build_object(k, n->k); end if;
  end loop;
  if nd = '{}'::jsonb then return null; end if;
  insert into public.record_history(company_id, table_name, record_id, doc_number, action, old_data, new_data)
  values (new.company_id, tg_table_name, new.id, new.doc_number,
    case when new.voided_at is not null and old.voided_at is null then 'anular'
         when new.voided_at is null and old.voided_at is not null then 'reactivar' else 'editar' end,
    od, nd);
  return null;
end $$;

do $$ declare t text; begin
  foreach t in array array['feedings','water_readings','samplings','harvests','expenses'] loop
    execute format('drop trigger if exists %1$s_control on public.%1$I', t);
    execute format('create trigger %1$s_control before insert or update on public.%1$I for each row execute function public.record_control()', t);
    execute format('drop trigger if exists %1$s_log on public.%1$I', t);
    execute format('create trigger %1$s_log after update on public.%1$I for each row execute function public.record_log()', t);
  end loop;
end $$;

-- -------------------------------------------------------------------------------------
-- Permisos: corregir sin borrar
-- -------------------------------------------------------------------------------------
-- Alimentación, agua y muestreos: la administración siempre; quien lo registró, durante 2 días.
drop policy if exists feedings_modify  on public.feedings;
drop policy if exists water_modify     on public.water_readings;
drop policy if exists samplings_modify on public.samplings;
create policy feedings_modify on public.feedings for update
  using (public.is_admin(company_id) or (public.is_member(company_id) and created_by = auth.uid() and created_at > now() - interval '2 days'))
  with check (public.is_member(company_id));
create policy water_modify on public.water_readings for update
  using (public.is_admin(company_id) or (public.is_member(company_id) and created_by = auth.uid() and created_at > now() - interval '2 days'))
  with check (public.is_member(company_id));
create policy samplings_modify on public.samplings for update
  using (public.is_admin(company_id) or (public.is_member(company_id) and created_by = auth.uid() and created_at > now() - interval '2 days'))
  with check (public.is_member(company_id));
-- Los registros numerados no se borran (se anulan). Borrar un ciclo sigue borrando sus registros.
drop policy if exists feedings_delete  on public.feedings;
drop policy if exists water_delete     on public.water_readings;
drop policy if exists samplings_delete on public.samplings;
-- Cosechas y gastos: solo administración, sin borrar.
drop policy if exists harvests_write on public.harvests;
drop policy if exists expenses_write on public.expenses;
drop policy if exists harvests_insert on public.harvests;
drop policy if exists harvests_update on public.harvests;
drop policy if exists expenses_insert on public.expenses;
drop policy if exists expenses_update on public.expenses;
create policy harvests_insert on public.harvests for insert with check (public.is_admin(company_id));
create policy harvests_update on public.harvests for update using (public.is_admin(company_id)) with check (public.is_admin(company_id));
create policy expenses_insert on public.expenses for insert with check (public.is_admin(company_id));
create policy expenses_update on public.expenses for update using (public.is_admin(company_id)) with check (public.is_admin(company_id));

-- -------------------------------------------------------------------------------------
-- Costos: un registro anulado sale del libro; el número viaja como documento al ERP.
-- El costo va a la etapa de la corrida (0009); la 0012 agrega la etapa elegida en el gasto.
-- -------------------------------------------------------------------------------------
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

create or replace function public.cost_on_expense() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.companies where id = old.company_id) then
      perform public.cost_sync_source(old.company_id, 'expense', old.id, null, 'IND', old.date, null, null, 0);
    end if;
    return null;
  end if;
  perform public.cost_sync_source(new.company_id, 'expense', new.id, public.cost_stage(new.cycle_id, '30'),
    public.cost_expense_element(new.category), new.date, new.quantity, new.unit,
    case when new.voided_at is null then new.amount else 0 end,
    coalesce(nullif(trim(new.invoice_number), ''), case when new.doc_number is not null then 'GAS-' || lpad(new.doc_number::text, 6, '0') end),
    coalesce(new.note, new.supplier));
  return null;
end $$;
