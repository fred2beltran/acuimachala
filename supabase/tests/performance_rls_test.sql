-- Verificación de Fase 2 (migración 0068_indices_rls_performance.sql):
-- Ejecutar en SQL Editor o psql sobre el proyecto destino.

-- 1. Cero políticas FOR ALL superpuestas con SELECT en las 10 tablas optimizadas
do $$
declare dup int;
begin
  select count(*) into dup
    from pg_policies
   where schemaname = 'public'
     and tablename in (
       'cost_categories', 'cycles', 'farms', 'growth_reference',
       'inventory_settings', 'memberships', 'ponds', 'product_accounts',
       'suppliers', 'warehouses'
     )
     and cmd = 'ALL';
  if dup <> 0 then
    raise exception 'Aún existen % políticas FOR ALL en tablas con SELECT separado', dup;
  end if;
end $$;

-- 2. Las 4 políticas auth_rls_initplan usan (select auth.uid())
do $$
declare bad int;
begin
  select count(*) into bad
    from pg_policies
   where schemaname = 'public'
     and policyname in ('feedings_modify', 'samplings_modify', 'water_modify', 'platform_admins_self')
     and (qual not like '%SELECT auth.uid()%' and qual not like '%select auth.uid()%');
  if bad <> 0 then
    raise exception '% políticas aún evalúan auth.uid() por fila sin initplan', bad;
  end if;
end $$;

-- 3. accounting_rebuild tiene firma única (uuid, date, date, text[]) con privilegios seguros
do $$
declare cnt int;
begin
  select count(*) into cnt
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'accounting_rebuild';
  if cnt <> 1 then
    raise exception 'Se esperaba 1 sobrecarga de accounting_rebuild y existen %', cnt;
  end if;
  if has_function_privilege('anon', 'public.accounting_rebuild(uuid, date, date, text[])', 'EXECUTE') then
    raise exception 'anon NO debe poder ejecutar accounting_rebuild';
  end if;
  if not has_function_privilege('authenticated', 'public.accounting_rebuild(uuid, date, date, text[])', 'EXECUTE') then
    raise exception 'authenticated DEBE poder ejecutar accounting_rebuild';
  end if;
end $$;
