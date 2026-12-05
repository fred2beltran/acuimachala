-- 0023: cuentas contables por producto (Administración › Cuentas contables).
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0022. No borra datos y se puede repetir.
--
-- Cada producto del ERP (por su código, ej. 02-ALI-ADA-0004) tiene su cuenta débito (a dónde va el costo,
-- ej. 1.2.03.01.001 Animales vivos en crecimiento) y su cuenta crédito (de dónde sale, ej. 1.1.03.01.001
-- Inventario de materiales directos). Con esto se arma el diario contable de cada movimiento.
--
-- movement: "todos" es la cuenta por defecto del producto. Si un movimiento necesita otras cuentas
-- (descargo, siembra, cosecha), se agrega una fila para ese movimiento y tiene prioridad.
-- Los productos siguen siendo del ERP: aquí solo se guarda su código (y el nombre si el Excel lo trae).

create table if not exists public.product_accounts (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null references public.companies(id) on delete cascade,
  product_code   text not null check (product_code <> '' and product_code = btrim(product_code)),
  product_name   text,
  movement       text not null default 'todos' check (movement in ('todos', 'descargo', 'siembra', 'cosecha')),
  debit_account  text not null check (debit_account ~ '^[0-9]+(\.[0-9]+)*$'),
  debit_name     text,
  credit_account text not null check (credit_account ~ '^[0-9]+(\.[0-9]+)*$'),
  credit_name    text,
  updated_at     timestamptz not null default now(),
  updated_by     uuid references auth.users(id) on delete set null default auth.uid()
);
create unique index if not exists product_accounts_key on public.product_accounts(company_id, product_code, movement);

alter table public.product_accounts enable row level security;
drop policy if exists product_accounts_select on public.product_accounts;
drop policy if exists product_accounts_admin  on public.product_accounts;
create policy product_accounts_select on public.product_accounts for select using (public.is_member(company_id));
create policy product_accounts_admin  on public.product_accounts for all using (public.is_admin(company_id)) with check (public.is_admin(company_id));
grant select, insert, update, delete on public.product_accounts to authenticated;

-- Carga desde Excel en una sola transacción: si algo falla no queda a medias.
-- rows: [{product_code, product_name, movement, debit_account, debit_name, credit_account, credit_name}]
-- replace_all: true borra antes las cuentas que no vengan en el archivo.
create or replace function public.import_product_accounts(cid uuid, rows jsonb, replace_all boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare n_new int; n_upd int; n_del int := 0;
begin
  if not public.is_admin(cid) then
    raise exception 'Solo la administración puede cargar cuentas contables' using errcode = '42501';
  end if;
  drop table if exists _pa;
  create temp table _pa on commit drop as
    select btrim(r.product_code) as product_code, nullif(btrim(r.product_name), '') as product_name,
           coalesce(nullif(r.movement, ''), 'todos') as movement,
           btrim(r.debit_account) as debit_account, nullif(btrim(r.debit_name), '') as debit_name,
           btrim(r.credit_account) as credit_account, nullif(btrim(r.credit_name), '') as credit_name
    from jsonb_to_recordset(rows) as r(product_code text, product_name text, movement text,
                                       debit_account text, debit_name text, credit_account text, credit_name text);
  select count(*) into n_new from _pa t
   where not exists (select 1 from public.product_accounts a where a.company_id = cid and a.product_code = t.product_code and a.movement = t.movement);
  n_upd := (select count(*) from _pa) - n_new;
  if replace_all then
    delete from public.product_accounts a where a.company_id = cid
      and not exists (select 1 from _pa t where t.product_code = a.product_code and t.movement = a.movement);
    get diagnostics n_del = row_count;
  end if;
  insert into public.product_accounts as a (company_id, product_code, product_name, movement, debit_account, debit_name, credit_account, credit_name)
    select cid, t.product_code, t.product_name, t.movement, t.debit_account, t.debit_name, t.credit_account, t.credit_name from _pa t
  on conflict (company_id, product_code, movement) do update set
    product_name = coalesce(excluded.product_name, a.product_name),
    debit_account = excluded.debit_account, debit_name = excluded.debit_name,
    credit_account = excluded.credit_account, credit_name = excluded.credit_name,
    updated_at = now(), updated_by = auth.uid();
  return jsonb_build_object('nuevas', n_new, 'actualizadas', n_upd, 'borradas', n_del);
end $$;
revoke all on function public.import_product_accounts(uuid, jsonb, boolean) from public;
grant execute on function public.import_product_accounts(uuid, jsonb, boolean) to authenticated;

-- Para los diarios: cuentas de un producto en un movimiento (la del movimiento o, si no hay, la general).
create or replace function public.product_account_for(cid uuid, code text, mov text)
returns public.product_accounts language sql stable security invoker set search_path = public as $$
  select a.* from public.product_accounts a
   where a.company_id = cid and a.product_code = btrim(code) and a.movement in (mov, 'todos')
   order by (a.movement = mov) desc
   limit 1
$$;
grant execute on function public.product_account_for(uuid, text, text) to authenticated;

notify pgrst, 'reload schema';
