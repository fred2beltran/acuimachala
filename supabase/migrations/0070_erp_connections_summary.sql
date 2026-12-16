-- Resumen no sensible de conexiones ERP para mostrar la conexión activa en cada ventana
-- y permitir a administradores cambiarla desde la barra superior contextual.
-- Nunca expone password_enc, agent_key_enc ni cf_access_secret_enc. Repetible.

create or replace function public.erp_connections_summary(p_company uuid)
returns table(
  id uuid,
  name text,
  database_name text,
  host text,
  port integer,
  last_test_ok boolean,
  is_active boolean
)
language sql
stable security definer
set search_path = public, pg_temp
as $$
  with active as (
    select s.connection_id
      from public.inventory_settings s
     where s.company_id = p_company
     limit 1
  )
  select c.id,
         c.name,
         c.database_name,
         c.host,
         c.port,
         c.last_test_ok,
         coalesce(c.id = (select connection_id from active), false) as is_active
    from public.db_connections c
   where c.company_id = p_company
     and public.is_member(p_company)
     and (
       public.is_admin(p_company)
       or c.id = (select connection_id from active)
     )
   order by c.created_at, c.name
$$;

revoke all on function public.erp_connections_summary(uuid) from public, anon;
grant execute on function public.erp_connections_summary(uuid) to authenticated;

notify pgrst, 'reload schema';

insert into public.schema_migrations (version, name) values ('0070', 'erp_connections_summary') on conflict (version) do nothing;
