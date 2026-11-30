-- Suscripciones: catálogo de planes, pagos registrados y vencimiento.
-- El cobro es manual por ahora (transferencia): el dueño de la plataforma
-- registra el pago y el plan queda activo hasta la fecha pagada. Si vence,
-- la camaronera vuelve a los límites del plan gratis sin perder datos.

-- Catálogo de planes (precios editables por el dueño de la plataforma).
create table public.plans (
  code          text primary key check (code in ('gratis', 'basico', 'pro')),
  name          text not null,
  pond_limit    int  not null check (pond_limit > 0),
  price_month   numeric(10,2) check (price_month >= 0),   -- USD; null = por definir
  description   text,
  sort_order    int  not null default 0
);
insert into public.plans(code, name, pond_limit, price_month, description, sort_order) values
  ('gratis', 'Gratis', 3,   0,    'Hasta 3 piscinas. Para empezar.', 0),
  ('basico', 'Básico', 15,  null, 'Hasta 15 piscinas y todo el equipo.', 1),
  ('pro',    'Pro',    200, null, 'Camaroneras grandes y varias fincas.', 2);

alter table public.companies
  add column plan_expires_at date,
  add constraint companies_plan_fk foreign key (plan) references public.plans(code);

-- Dueños de la plataforma (Freddy). Se agregan a mano desde el SQL Editor.
create table public.platform_admins (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  created_at  timestamptz not null default now()
);

create or replace function public.is_platform_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.platform_admins where user_id = auth.uid());
$$;

-- Límite efectivo: si el plan pagado venció, rigen los límites del plan gratis.
create or replace function public.effective_pond_limit(cid uuid) returns int
language sql stable security definer set search_path = public as $$
  select case
    when c.plan <> 'gratis' and c.plan_expires_at is not null and c.plan_expires_at < current_date
      then (select pond_limit from public.plans where code = 'gratis')
    else c.pond_limit end
  from public.companies c where c.id = cid;
$$;

create or replace function public.enforce_pond_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare lim int; n int;
begin
  lim := public.effective_pond_limit(new.company_id);
  select count(*) into n from public.ponds where company_id = new.company_id;
  if n >= lim then
    raise exception 'Tu plan permite % piscinas. Mejora el plan para agregar más.', lim
      using errcode = 'P0001';
  end if;
  return new;
end $$;

-- Pagos recibidos.
create table public.payments (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references public.companies(id) on delete cascade,
  plan          text not null references public.plans(code),
  amount        numeric(10,2) not null check (amount >= 0),
  method        text not null default 'transferencia' check (method in ('transferencia', 'efectivo', 'tarjeta', 'otro')),
  reference     text,
  paid_until    date not null,
  recorded_by   uuid references auth.users(id) on delete set null default auth.uid(),
  created_at    timestamptz not null default now()
);
create index payments_company_idx on public.payments(company_id, created_at desc);

-- Registrar un pago y activar el plan hasta la fecha pagada (solo dueño de la plataforma).
create or replace function public.record_payment(
  cid uuid, plan_code text, amount numeric, paid_until date,
  pay_method text default 'transferencia', pay_reference text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare pid uuid; lim int;
begin
  if not public.is_platform_admin() then raise exception 'Solo el administrador de la plataforma'; end if;
  select pond_limit into lim from public.plans where code = plan_code;
  if lim is null then raise exception 'Plan desconocido: %', plan_code; end if;
  insert into public.payments(company_id, plan, amount, method, reference, paid_until)
    values (cid, plan_code, amount, pay_method, pay_reference, paid_until) returning id into pid;
  update public.companies
    set plan = plan_code, pond_limit = lim, plan_expires_at = paid_until
    where id = cid;
  return pid;
end $$;

-- Resumen de clientes para el panel del dueño.
create or replace function public.platform_companies()
returns table (id uuid, name text, plan text, plan_expires_at date, pond_count bigint,
               member_count bigint, admin_email text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select c.id, c.name, c.plan, c.plan_expires_at,
         (select count(*) from public.ponds p where p.company_id = c.id),
         (select count(*) from public.memberships m where m.company_id = c.id),
         (select u.email::text from public.memberships m join auth.users u on u.id = m.user_id
           where m.company_id = c.id and m.role = 'admin' order by m.created_at limit 1),
         c.created_at
  from public.companies c
  where public.is_platform_admin()
  order by c.created_at desc;
$$;

-- Seguridad ----------------------------------------------------------------------
alter table public.plans           enable row level security;
alter table public.platform_admins enable row level security;
alter table public.payments        enable row level security;

create policy plans_read on public.plans for select using (true);
create policy plans_admin on public.plans for update
  using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy platform_admins_self on public.platform_admins for select using (user_id = auth.uid());
create policy payments_read on public.payments for select
  using (public.is_admin(company_id) or public.is_platform_admin());

grant select on public.plans to authenticated, anon;
grant update (name, price_month, description, pond_limit) on public.plans to authenticated;
grant select on public.platform_admins to authenticated;
grant select on public.payments to authenticated;
grant execute on function public.is_platform_admin() to authenticated;
grant execute on function public.effective_pond_limit(uuid) to authenticated;
grant execute on function public.record_payment(uuid, text, numeric, date, text, text) to authenticated;
grant execute on function public.platform_companies() to authenticated;
