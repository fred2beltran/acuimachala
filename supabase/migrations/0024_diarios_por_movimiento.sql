-- 0024: diario contable mensual (descargos de bodega y siembras).
--
-- Cada movimiento guarda aquí sus líneas; la pantalla Diarios contables las suma en un solo diario por mes,
-- con fecha del último día del mes.
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0023. No borra datos y se puede repetir.
--
-- Asiento modelo (consumo directo de materia prima: larvas y balanceado):
--   Debe  1.2.03.01.001 ANIMALES VIVOS EN CRECIMIENTO   con el centro de costo del ERP de la etapa (1.12.002.2601.20)
--   Haber 1.1.03.01.001 INV. DE MATERIALES DIRECTOS MPD. sin centro de costo
-- por el costo del movimiento, con partida doble. Las cuentas salen de Administración › Cuentas contables
-- (cuenta del movimiento o, si no hay, la general del producto).
--
-- - Al confirmar un descargo se genera su diario; al anularlo, el diario queda anulado.
-- - Al grabar una siembra con larva del ERP se genera su diario (etapa 20 Siembra).
-- - Un producto sin cuentas deja el diario "incompleto" (línea sin cuenta). Después de configurar las cuentas,
--   "Actualizar diarios" en la pantalla Diarios contables los vuelve a armar.
-- - Un diario ya exportado (exported_at) no se vuelve a armar.

create table if not exists public.accounting_entries (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null references public.companies(id) on delete cascade,
  source       text not null check (source in ('descargo', 'siembra')),
  source_id    uuid not null,
  date         date not null,
  doc          text,
  description  text,
  status       text not null default 'incompleto' check (status in ('incompleto', 'listo', 'anulado')),
  missing      text,
  total_debit  numeric(16,2) not null default 0,
  total_credit numeric(16,2) not null default 0,
  exported_at  timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (company_id, source, source_id)
);
create index if not exists accounting_entries_date on public.accounting_entries(company_id, date desc);

create table if not exists public.accounting_entry_lines (
  id               uuid primary key default gen_random_uuid(),
  entry_id         uuid not null references public.accounting_entries(id) on delete cascade,
  company_id       uuid not null references public.companies(id) on delete cascade,
  line_no          int  not null,
  account_code     text,
  account_name     text,
  cost_center_code text,
  debit            numeric(16,2) not null default 0 check (debit >= 0),
  credit           numeric(16,2) not null default 0 check (credit >= 0),
  description      text
);
create index if not exists accounting_entry_lines_entry on public.accounting_entry_lines(entry_id, line_no);

alter table public.accounting_entries     enable row level security;
alter table public.accounting_entry_lines enable row level security;
drop policy if exists accounting_entries_select on public.accounting_entries;
drop policy if exists accounting_entries_admin  on public.accounting_entries;
drop policy if exists accounting_entry_lines_select on public.accounting_entry_lines;
create policy accounting_entries_select on public.accounting_entries for select using (public.is_admin(company_id));
create policy accounting_entries_admin  on public.accounting_entries for update using (public.is_admin(company_id)) with check (public.is_admin(company_id));
create policy accounting_entry_lines_select on public.accounting_entry_lines for select using (public.is_admin(company_id));
grant select, update on public.accounting_entries to authenticated;
grant select on public.accounting_entry_lines to authenticated;

-- Código del centro de costo del ERP de la etapa de una corrida (1.12.002.2601.20).
create or replace function public.stage_center_code(cyid uuid, stage text) returns text
language sql security definer set search_path = public as $$
  select coalesce(c.erp_code, c.path) from public.cost_centers c where c.id = public.cost_stage(cyid, coalesce(nullif(stage, ''), '30'))
$$;

-- Escribe las líneas de un diario: lns = [{product_code, center, amount, description}]. Debe por producto y
-- centro (agrupado por cuenta y centro); haber por cuenta crédito, sin centro. Devuelve el id del diario.
create or replace function public.accounting_write_entry(cid uuid, src text, sid uuid, d date, p_doc text, p_desc text,
                                                       mov text, lns jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare eid uuid; ex timestamptz; miss text; td numeric; tc numeric;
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

  drop table if exists _ae;
  create temp table _ae on commit drop as
    select l.product_code, l.center, round(l.amount, 2) as amount, l.description,
           a.debit_account, a.debit_name, a.credit_account, a.credit_name
      from jsonb_to_recordset(lns) as l(product_code text, center text, amount numeric, description text)
      left join lateral public.product_account_for(cid, l.product_code, mov) a on true
     where round(coalesce(l.amount, 0), 2) <> 0;

  insert into public.accounting_entry_lines(entry_id, company_id, line_no, account_code, account_name, cost_center_code, debit, credit, description)
  select eid, cid, row_number() over (order by side, account_code nulls last, center nulls last), account_code, account_name, center,
         case when side = 1 then amount else 0 end, case when side = 2 then amount else 0 end, description
  from (
    select 1 as side, debit_account as account_code, min(debit_name) as account_name, center, sum(amount) as amount,
           string_agg(distinct description, ' · ') as description
      from _ae group by debit_account, center
    union all
    select 2, credit_account, min(credit_name), null, sum(amount), p_desc
      from _ae group by credit_account
  ) x where amount <> 0;

  select string_agg(distinct product_code, ', ') into miss from _ae where debit_account is null or credit_account is null;
  select coalesce(sum(debit), 0), coalesce(sum(credit), 0) into td, tc from public.accounting_entry_lines where entry_id = eid;
  update public.accounting_entries set
    total_debit = td, total_credit = tc,
    missing = case when miss is not null then 'Sin cuentas contables: ' || miss
                   when td = 0 then 'Sin valor' end,
    status = case when miss is null and td > 0 and td = tc then 'listo' else 'incompleto' end
  where id = eid;
  return eid;
end $$;

-- Diario de un descargo de bodega confirmado.
create or replace function public.accounting_build_descargo(p_id uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare h public.feed_issues; lns jsonb;
begin
  select * into h from public.feed_issues where id = p_id;
  if not found then return null; end if;
  if h.status = 'anulado' then
    update public.accounting_entries set status = 'anulado', updated_at = now()
     where company_id = h.company_id and source = 'descargo' and source_id = p_id and exported_at is null;
    return null;
  end if;
  if h.status not in ('confirmado', 'contabilizado') then return null; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'product_code', l.item_code,
           'center', public.stage_center_code(l.cycle_id, l.phase_code),
           'amount', l.subtotal,
           'description', coalesce(f.name || ' ', '') || p.name)), '[]')
    into lns
    from public.feed_issue_lines l
    join public.cycles c on c.id = l.cycle_id
    join public.ponds p on p.id = c.pond_id
    left join public.farms f on f.id = p.farm_id
   where l.issue_id = p_id;
  return public.accounting_write_entry(h.company_id, 'descargo', p_id, h.date, public.feed_issue_label(h.doc_number),
    'Descargo ' || public.feed_issue_label(h.doc_number) || coalesce(' · ' || nullif(trim(h.reference), ''), ''), 'descargo', lns);
end $$;

-- Diario de una siembra con larva del ERP (etapa 20 Siembra).
create or replace function public.accounting_build_siembra(cyid uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare c record; label text;
begin
  select cy.*, p.name as pond_name, f.name as farm_name into c
    from public.cycles cy join public.ponds p on p.id = cy.pond_id left join public.farms f on f.id = p.farm_id
   where cy.id = cyid;
  if not found or c.larvae_item_code is null then return null; end if;
  label := coalesce(c.farm_name || ' ', '') || c.pond_name;
  return public.accounting_write_entry(c.company_id, 'siembra', cyid, c.stocking_date, 'Siembra ' || c.pond_name,
    'Siembra ' || label || coalesce(' · ' || c.larvae_item_name, ''), 'siembra',
    jsonb_build_array(jsonb_build_object('product_code', c.larvae_item_code, 'center', public.stage_center_code(cyid, '20'),
                                         'amount', c.larvae_cost, 'description', 'Siembra ' || label)));
end $$;

create or replace function public.accounting_on_feed_issue() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status then perform public.accounting_build_descargo(new.id); end if;
  return null;
end $$;
drop trigger if exists zz_accounting_feed_issue on public.feed_issues;
create trigger zz_accounting_feed_issue after update of status on public.feed_issues
  for each row execute function public.accounting_on_feed_issue();

create or replace function public.accounting_on_cycle() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.larvae_item_code is not null and (tg_op = 'INSERT' or (new.larvae_cost, new.larvae_item_code, new.stocking_date, new.pond_id)
       is distinct from (old.larvae_cost, old.larvae_item_code, old.stocking_date, old.pond_id)) then
    perform public.accounting_build_siembra(new.id);
  end if;
  return null;
end $$;
drop trigger if exists zz_accounting_cycle on public.cycles;
create trigger zz_accounting_cycle after insert or update on public.cycles
  for each row execute function public.accounting_on_cycle();

-- "Actualizar diarios": arma o vuelve a armar los diarios no exportados entre dos fechas
-- (descargos confirmados o anulados y siembras con larva del ERP). Devuelve cuántos revisó.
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
  return n;
end $$;

revoke all on function public.accounting_write_entry(uuid, text, uuid, date, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.accounting_build_descargo(uuid) from public, anon, authenticated;
revoke all on function public.accounting_build_siembra(uuid) from public, anon, authenticated;
revoke all on function public.stage_center_code(uuid, text) from public, anon, authenticated;
grant execute on function public.accounting_rebuild(uuid, date, date) to authenticated;

notify pgrst, 'reload schema';
