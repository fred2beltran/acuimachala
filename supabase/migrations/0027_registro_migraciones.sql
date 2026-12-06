-- 0027: registro de migraciones aplicadas. Desde aquí, cada migración termina con su propio
-- insert en esta tabla, y Ajustes › Versión muestra las del repositorio que faltan en Supabase.
--
-- Se ejecuta una vez en el editor SQL de Supabase. No borra datos y se puede repetir.
--
-- Registra como ya aplicadas de la 0001 a la 0024 y la 0026 (las que estaban en producción al
-- crear este registro). La 0025 (rendimiento) queda pendiente. Si alguna de las registradas no
-- se ejecutó, bórrala de la tabla:  delete from public.schema_migrations where version = 'NNNN';

create table if not exists public.schema_migrations (
  version text primary key,
  name text not null,
  applied_at timestamptz not null default now()
);
alter table public.schema_migrations enable row level security;
drop policy if exists schema_migrations_select on public.schema_migrations;
create policy schema_migrations_select on public.schema_migrations for select to authenticated using (true);
revoke all on public.schema_migrations from anon, authenticated;
grant select on public.schema_migrations to authenticated;

insert into public.schema_migrations (version, name) values
  ('0001', 'nucleo'),
  ('0002', 'permisos'),
  ('0003', 'invitaciones'),
  ('0004', 'suscripciones'),
  ('0005', 'rangos_agua'),
  ('0006', 'sin_planes'),
  ('0007', 'costos'),
  ('0008', 'fases_codigos_erp'),
  ('0009', 'estructura_5_niveles'),
  ('0010', 'muestreo_detalle'),
  ('0011', 'registros_numerados'),
  ('0012', 'gastos_por_etapa'),
  ('0013', 'costos_categorias_prorrateo'),
  ('0014', 'curva_referencia'),
  ('0015', 'conexiones_bd'),
  ('0016', 'conexiones_agente'),
  ('0017', 'permisos_curva_conexiones'),
  ('0018', 'descargo_alimento'),
  ('0019', 'productos_del_erp'),
  ('0020', 'etapa_por_linea'),
  ('0021', 'estado_piscina_por_ciclo'),
  ('0022', 'siembra_larvas_erp'),
  ('0023', 'cuentas_contables_producto'),
  ('0024', 'diarios_por_movimiento'),
  ('0026', 'modo_explicativo'),
  ('0027', 'registro_migraciones')
on conflict (version) do nothing;
