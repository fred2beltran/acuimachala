-- Permisos explícitos para el rol "authenticated".
-- Algunos proyectos nuevos de Supabase no dan acceso automático a las tablas
-- nuevas; sin estos GRANT la app no puede leer la empresa recién creada y el
-- alta de la camaronera vuelve siempre a la misma pantalla. La seguridad por
-- fila (RLS) sigue limitando qué filas ve cada usuario.

grant usage on schema public to authenticated;

grant select on public.companies to authenticated;
grant update (name) on public.companies to authenticated;

grant select, insert, update, delete on
  public.memberships,
  public.ponds,
  public.cycles,
  public.feedings,
  public.water_readings,
  public.samplings,
  public.harvests,
  public.expenses
to authenticated;

grant execute on function public.create_company(text) to authenticated;
grant execute on function public.is_member(uuid) to authenticated;
grant execute on function public.is_admin(uuid) to authenticated;
