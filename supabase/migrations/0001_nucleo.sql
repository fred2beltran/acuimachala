-- Núcleo v1: multiempresa, piscinas, ciclos, registros diarios, muestreos, cosechas y gastos.
-- Cada fila pertenece a una empresa (company_id) y la seguridad por fila (RLS)
-- garantiza que un usuario solo vea las empresas de las que es miembro.

create extension if not exists pgcrypto;

-- Empresas (clientes del SaaS) ------------------------------------------------
create table public.companies (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(trim(name)) > 0),
  plan        text not null default 'gratis' check (plan in ('gratis', 'basico', 'pro')),
  pond_limit  int  not null default 3 check (pond_limit > 0),
  created_at  timestamptz not null default now()
);

create table public.memberships (
  company_id  uuid not null references public.companies(id) on delete cascade,
  user_id     uuid not null references auth.users(id) on delete cascade,
  role        text not null check (role in ('admin', 'campo')),
  created_at  timestamptz not null default now(),
  primary key (company_id, user_id)
);
create index memberships_user_idx on public.memberships(user_id);

-- Funciones de acceso (security definer para no recurrir en RLS) --------------
create or replace function public.is_member(cid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.memberships m
                 where m.company_id = cid and m.user_id = auth.uid());
$$;

create or replace function public.is_admin(cid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.memberships m
                 where m.company_id = cid and m.user_id = auth.uid() and m.role = 'admin');
$$;

-- Alta de empresa: crea la empresa y deja al usuario como admin.
create or replace function public.create_company(company_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare cid uuid;
begin
  if auth.uid() is null then raise exception 'no autenticado'; end if;
  insert into public.companies(name) values (company_name) returning id into cid;
  insert into public.memberships(company_id, user_id, role) values (cid, auth.uid(), 'admin');
  return cid;
end $$;

-- Piscinas --------------------------------------------------------------------
create table public.ponds (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies(id) on delete cascade,
  name        text not null,
  hectares    numeric(8,2) not null check (hectares > 0),
  status      text not null default 'preparacion' check (status in ('activa', 'preparacion', 'seca')),
  created_at  timestamptz not null default now(),
  unique (company_id, name)
);

-- Límite de piscinas según el plan de la empresa.
create or replace function public.enforce_pond_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare lim int; n int;
begin
  select pond_limit into lim from public.companies where id = new.company_id;
  select count(*) into n from public.ponds where company_id = new.company_id;
  if n >= lim then
    raise exception 'Tu plan permite % piscinas. Mejora el plan para agregar más.', lim
      using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger ponds_limit before insert on public.ponds
  for each row execute function public.enforce_pond_limit();

-- Ciclos de cultivo (siembra → cosecha) ----------------------------------------
create table public.cycles (
  id                 uuid primary key default gen_random_uuid(),
  company_id         uuid not null references public.companies(id) on delete cascade,
  pond_id            uuid not null references public.ponds(id) on delete cascade,
  stocking_date      date not null,
  larvae_stocked     int  not null check (larvae_stocked > 0),
  stocking_weight_g  numeric(8,3) not null default 0 check (stocking_weight_g >= 0),
  larvae_cost        numeric(12,2) not null default 0 check (larvae_cost >= 0),
  hatchery           text,
  closed_at          date,
  created_at         timestamptz not null default now()
);
-- Solo un ciclo abierto por piscina.
create unique index cycles_one_open_per_pond on public.cycles(pond_id) where closed_at is null;
create index cycles_company_idx on public.cycles(company_id);

-- Alimentación diaria
create table public.feedings (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies(id) on delete cascade,
  cycle_id    uuid not null references public.cycles(id) on delete cascade,
  date        date not null,
  kg          numeric(10,2) not null check (kg >= 0),
  brand       text,
  cost        numeric(12,2) not null default 0 check (cost >= 0),
  created_by  uuid references auth.users(id) default auth.uid(),
  created_at  timestamptz not null default now()
);
create index feedings_cycle_idx on public.feedings(cycle_id, date);

-- Calidad de agua
create table public.water_readings (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null references public.companies(id) on delete cascade,
  cycle_id     uuid not null references public.cycles(id) on delete cascade,
  taken_at     timestamptz not null default now(),
  oxygen_mg_l  numeric(5,2),
  ph           numeric(4,2),
  temp_c       numeric(4,1),
  salinity_ppt numeric(5,1),
  water_exchange_pct numeric(5,1),
  created_by   uuid references auth.users(id) default auth.uid(),
  created_at   timestamptz not null default now()
);
create index water_cycle_idx on public.water_readings(cycle_id, taken_at);

-- Muestreos (biometría y población)
create table public.samplings (
  id                    uuid primary key default gen_random_uuid(),
  company_id            uuid not null references public.companies(id) on delete cascade,
  cycle_id              uuid not null references public.cycles(id) on delete cascade,
  date                  date not null,
  avg_weight_g          numeric(8,3) not null check (avg_weight_g > 0),
  estimated_population  int check (estimated_population >= 0),
  mortality_count       int not null default 0 check (mortality_count >= 0),
  notes                 text,
  created_by            uuid references auth.users(id) default auth.uid(),
  created_at            timestamptz not null default now()
);
create index samplings_cycle_idx on public.samplings(cycle_id, date);

-- Cosechas (puede haber parciales)
create table public.harvests (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references public.companies(id) on delete cascade,
  cycle_id      uuid not null references public.cycles(id) on delete cascade,
  date          date not null,
  pounds        numeric(12,2) not null check (pounds > 0),
  avg_weight_g  numeric(8,3),
  price_per_lb  numeric(8,2) not null default 0 check (price_per_lb >= 0),
  buyer         text,
  created_at    timestamptz not null default now()
);
create index harvests_cycle_idx on public.harvests(cycle_id);

-- Otros gastos del ciclo
create table public.expenses (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies(id) on delete cascade,
  cycle_id    uuid not null references public.cycles(id) on delete cascade,
  date        date not null,
  category    text not null check (category in ('energia', 'insumos', 'mano_obra', 'combustible', 'otros')),
  amount      numeric(12,2) not null check (amount >= 0),
  note        text,
  created_at  timestamptz not null default now()
);
create index expenses_cycle_idx on public.expenses(cycle_id);

-- Coherencia: el ciclo y la piscina deben ser de la misma empresa que la fila.
create or replace function public.check_same_company() returns trigger
language plpgsql security definer set search_path = public as $$
declare parent_company uuid;
begin
  if tg_table_name = 'cycles' then
    select company_id into parent_company from public.ponds where id = new.pond_id;
  else
    select company_id into parent_company from public.cycles where id = new.cycle_id;
  end if;
  if parent_company is distinct from new.company_id then
    raise exception 'El registro no pertenece a la misma empresa';
  end if;
  return new;
end $$;
create trigger cycles_same_company before insert or update on public.cycles
  for each row execute function public.check_same_company();
create trigger feedings_same_company before insert or update on public.feedings
  for each row execute function public.check_same_company();
create trigger water_same_company before insert or update on public.water_readings
  for each row execute function public.check_same_company();
create trigger samplings_same_company before insert or update on public.samplings
  for each row execute function public.check_same_company();
create trigger harvests_same_company before insert or update on public.harvests
  for each row execute function public.check_same_company();
create trigger expenses_same_company before insert or update on public.expenses
  for each row execute function public.check_same_company();

-- Seguridad por fila ----------------------------------------------------------
alter table public.companies      enable row level security;
alter table public.memberships    enable row level security;
alter table public.ponds          enable row level security;
alter table public.cycles         enable row level security;
alter table public.feedings       enable row level security;
alter table public.water_readings enable row level security;
alter table public.samplings      enable row level security;
alter table public.harvests       enable row level security;
alter table public.expenses       enable row level security;

-- Empresas: los miembros la ven; solo admin cambia el nombre. Plan y límite
-- los cambia solo el sistema de cobros (service role), no el usuario.
create policy companies_select on public.companies for select using (public.is_member(id));
create policy companies_update on public.companies for update using (public.is_admin(id)) with check (public.is_admin(id));
revoke update on public.companies from authenticated;
grant update (name) on public.companies to authenticated;

create policy memberships_select on public.memberships for select using (public.is_member(company_id));
create policy memberships_admin on public.memberships for all
  using (public.is_admin(company_id)) with check (public.is_admin(company_id));

-- Configuración (piscinas, ciclos, cosechas, gastos): ver miembros, escribir admin.
create policy ponds_select on public.ponds for select using (public.is_member(company_id));
create policy ponds_write  on public.ponds for all using (public.is_admin(company_id)) with check (public.is_admin(company_id));
create policy cycles_select on public.cycles for select using (public.is_member(company_id));
create policy cycles_write  on public.cycles for all using (public.is_admin(company_id)) with check (public.is_admin(company_id));
create policy harvests_select on public.harvests for select using (public.is_member(company_id));
create policy harvests_write  on public.harvests for all using (public.is_admin(company_id)) with check (public.is_admin(company_id));
create policy expenses_select on public.expenses for select using (public.is_member(company_id));
create policy expenses_write  on public.expenses for all using (public.is_admin(company_id)) with check (public.is_admin(company_id));

-- Registro de campo (alimento, agua, muestreos): cualquier miembro registra;
-- corregir o borrar lo hace el admin.
create policy feedings_select on public.feedings for select using (public.is_member(company_id));
create policy feedings_insert on public.feedings for insert with check (public.is_member(company_id));
create policy feedings_modify on public.feedings for update using (public.is_admin(company_id)) with check (public.is_admin(company_id));
create policy feedings_delete on public.feedings for delete using (public.is_admin(company_id));
create policy water_select on public.water_readings for select using (public.is_member(company_id));
create policy water_insert on public.water_readings for insert with check (public.is_member(company_id));
create policy water_modify on public.water_readings for update using (public.is_admin(company_id)) with check (public.is_admin(company_id));
create policy water_delete on public.water_readings for delete using (public.is_admin(company_id));
create policy samplings_select on public.samplings for select using (public.is_member(company_id));
create policy samplings_insert on public.samplings for insert with check (public.is_member(company_id));
create policy samplings_modify on public.samplings for update using (public.is_admin(company_id)) with check (public.is_admin(company_id));
create policy samplings_delete on public.samplings for delete using (public.is_admin(company_id));

grant execute on function public.create_company(text) to authenticated;
