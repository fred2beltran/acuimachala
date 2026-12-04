-- 0022: siembra con larvas de la bodega del ERP (línea 01-ACTIVOS BIOLOGICOS).
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0021. No borra datos y se puede repetir.
--
-- La corrida guarda de dónde salió la larva: bodega, producto del ERP, cantidad y costo unitario tal cual
-- los dio el ERP al grabar. El costo de larva (larvae_cost = cantidad × costo) sigue yendo a la etapa 20 Siembra.

alter table public.cycles add column if not exists larvae_warehouse_id uuid references public.warehouses(id) on delete set null;
alter table public.cycles add column if not exists larvae_item_code   text;
alter table public.cycles add column if not exists larvae_item_name   text;
alter table public.cycles add column if not exists larvae_unit_name   text;
alter table public.cycles add column if not exists larvae_qty         numeric(14,3);
alter table public.cycles add column if not exists larvae_unit_cost   numeric(14,6);

-- Que PostgREST vea las columnas nuevas sin esperar.
notify pgrst, 'reload schema';
