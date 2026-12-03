-- 0014: curva de crecimiento de referencia propia de cada empresa.
--
-- El tablero compara el peso de cada piscina con una curva de referencia. Sin esta tabla
-- (o si está vacía) usa la mejor corrida anterior. Con ella, la empresa carga su propia
-- curva (día de cultivo y peso esperado en gramos), que se usa en todas las piscinas.
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0013. No borra datos.

create table if not exists public.growth_reference (
  company_id uuid not null references public.companies(id) on delete cascade,
  day        integer not null check (day between 0 and 400),
  weight_g   numeric(8, 2) not null check (weight_g > 0 and weight_g <= 100),
  updated_at timestamptz not null default now(),
  primary key (company_id, day)
);

alter table public.growth_reference enable row level security;
drop policy if exists growth_reference_select on public.growth_reference;
drop policy if exists growth_reference_admin on public.growth_reference;
create policy growth_reference_select on public.growth_reference for select using (public.is_member(company_id));
create policy growth_reference_admin on public.growth_reference for all using (public.is_admin(company_id)) with check (public.is_admin(company_id));

grant select, insert, update, delete on public.growth_reference to authenticated;
