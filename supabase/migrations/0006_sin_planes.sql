-- Sin planes comerciales: Acuimachala es un sistema interno, no se vende.
-- Cada camaronera puede tener hasta 1000 piscinas y nada vence.
-- No borra tablas ni datos: plans y payments quedan en la base, sin uso.

alter table public.companies alter column pond_limit set default 1000;
update public.companies set pond_limit = 1000 where pond_limit < 1000;
update public.companies set plan_expires_at = null where plan_expires_at is not null;
update public.plans set pond_limit = 1000 where pond_limit < 1000;

-- El límite ya no depende de vencimientos.
create or replace function public.effective_pond_limit(cid uuid) returns int
language sql stable security definer set search_path = public as $$
  select c.pond_limit from public.companies c where c.id = cid;
$$;

create or replace function public.enforce_pond_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare lim int; n int;
begin
  lim := public.effective_pond_limit(new.company_id);
  select count(*) into n from public.ponds where company_id = new.company_id;
  if n >= lim then
    raise exception 'Esta camaronera llegó al máximo de % piscinas configurado.', lim
      using errcode = 'P0001';
  end if;
  return new;
end $$;
