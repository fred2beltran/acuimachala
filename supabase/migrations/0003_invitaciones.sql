-- Invitaciones: el admin invita por correo; cuando esa persona entra con ese
-- correo, la app acepta la invitación y la vuelve miembro de la empresa.
-- No necesita la clave de servicio: todo pasa por RLS y funciones acotadas.

create table public.invitations (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null references public.companies(id) on delete cascade,
  email        text not null check (email = lower(trim(email)) and email like '%@%'),
  role         text not null check (role in ('admin', 'campo')),
  invited_by   uuid references auth.users(id) on delete set null default auth.uid(),
  created_at   timestamptz not null default now(),
  accepted_at  timestamptz,
  unique (company_id, email)
);

alter table public.invitations enable row level security;
create policy invitations_admin on public.invitations for all
  using (public.is_admin(company_id)) with check (public.is_admin(company_id));

-- Acepta las invitaciones pendientes del correo del usuario actual.
create or replace function public.accept_invitations() returns int
language plpgsql security definer set search_path = public as $$
declare my_email text; n int := 0;
begin
  if auth.uid() is null then return 0; end if;
  select lower(email) into my_email from auth.users where id = auth.uid();
  if my_email is null then return 0; end if;

  insert into public.memberships(company_id, user_id, role)
  select i.company_id, auth.uid(), i.role
  from public.invitations i
  where i.email = my_email and i.accepted_at is null
  on conflict (company_id, user_id) do nothing;
  get diagnostics n = row_count;

  update public.invitations set accepted_at = now()
  where email = my_email and accepted_at is null;
  return n;
end $$;

-- Miembros de una empresa con su correo (auth.users no es legible desde la app).
create or replace function public.company_members(cid uuid)
returns table (user_id uuid, email text, role text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select m.user_id, u.email::text, m.role, m.created_at
  from public.memberships m join auth.users u on u.id = m.user_id
  where m.company_id = cid and public.is_member(cid)
  order by m.created_at;
$$;

-- Nunca dejar una empresa sin administrador.
create or replace function public.keep_one_admin() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- Si se está borrando la empresa entera (cascada), no hay nada que proteger.
  if not exists (select 1 from public.companies where id = old.company_id) then
    return coalesce(new, old);
  end if;
  if old.role = 'admin' and (tg_op = 'DELETE' or new.role <> 'admin') then
    if not exists (select 1 from public.memberships
                   where company_id = old.company_id and role = 'admin' and user_id <> old.user_id) then
      raise exception 'La empresa debe tener al menos un administrador';
    end if;
  end if;
  return coalesce(new, old);
end $$;
create trigger memberships_keep_admin before update or delete on public.memberships
  for each row execute function public.keep_one_admin();

grant select, insert, update, delete on public.invitations to authenticated;
grant execute on function public.accept_invitations() to authenticated;
grant execute on function public.company_members(uuid) to authenticated;
