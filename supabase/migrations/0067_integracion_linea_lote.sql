-- 0067: integración en línea o en lote por tipo de movimiento (Freddy, 2026-12-15, tabla en Ajustes › Diarios en el ERP).
--  linea: el movimiento de inventario y su asiento contable se integran al mismo tiempo (un asiento por movimiento).
--  lote:  al registrar solo va el inventario; la parte contable la integra el usuario al cerrar el periodo o cuando lo
--         requiera (un asiento por tipo y mes desde Diarios).
-- Por defecto, lo acordado: descargos de bodega en lote, lo demás en línea. Repetible.
alter table public.inventory_settings add column if not exists erp_asto_integracion jsonb not null default
  '{"descargo":"lote","siembra":"linea","cosecha":"linea","transferencia":"linea","prorrateo":"linea","valor_razonable":"linea","ajuste_corrida":"linea"}'::jsonb;

insert into public.schema_migrations (version, name) values ('0067', 'integracion_linea_lote') on conflict (version) do nothing;
