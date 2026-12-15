-- 0063: verificación de privilegios de funciones SECURITY DEFINER y search_path fijo.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    if has_function_privilege('anon', 'public.cost_ensure_farm_service(uuid, text)', 'EXECUTE') then
      raise exception 'FALLO: anon aún puede ejecutar cost_ensure_farm_service';
    end if;
    if has_function_privilege('anon', 'public.cost_seed_categories(uuid)', 'EXECUTE') then
      raise exception 'FALLO: anon aún puede ejecutar cost_seed_categories';
    end if;
    if has_function_privilege('anon', 'public.cost_juvenile_element(uuid)', 'EXECUTE') then
      raise exception 'FALLO: anon aún puede ejecutar cost_juvenile_element';
    end if;
    if has_function_privilege('anon', 'public.accounting_rebuild(uuid, date, date)', 'EXECUTE') then
      raise exception 'FALLO: anon aún puede ejecutar accounting_rebuild';
    end if;
    if not has_function_privilege('anon', 'public.erp_cost_centers(text)', 'EXECUTE') then
      raise exception 'FALLO: anon perdió permiso sobre erp_cost_centers';
    end if;
    if not has_function_privilege('anon', 'public.registro_erp_conexion(text)', 'EXECUTE') then
      raise exception 'FALLO: anon perdió permiso sobre registro_erp_conexion';
    end if;
  end if;

  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    if has_function_privilege('authenticated', 'public.cost_ensure_farm_service(uuid, text)', 'EXECUTE') then
      raise exception 'FALLO: authenticated aún puede ejecutar helper interno cost_ensure_farm_service';
    end if;
    if not has_function_privilege('authenticated', 'public.accounting_rebuild(uuid, date, date)', 'EXECUTE') then
      raise exception 'FALLO: authenticated perdió permiso sobre accounting_rebuild';
    end if;
    if not has_function_privilege('authenticated', 'public.farm_active_cycles(uuid, date)', 'EXECUTE') then
      raise exception 'FALLO: authenticated perdió permiso sobre farm_active_cycles';
    end if;
  end if;

  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proconfig is null
  ) then
    raise exception 'FALLO: quedan funciones en public con search_path mutable';
  end if;
end $$;

select 'security_hardening_test OK' as resultado;
