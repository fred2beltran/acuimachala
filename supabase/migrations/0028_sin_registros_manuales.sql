-- 0028: sin registros manuales de dinero ni inventario (decisión de la empresa, dic 2026).
-- Todo lo que mueve dinero o inventario entra por el ERP y genera su diario cuadrado:
--   - alimento: solo con un descargo de bodega (feedings con issue_line_id);
--   - costos a mano (expenses) y movimientos manuales del libro: ya no se crean.
-- Lo registrado antes se conserva como histórico (se puede anular, no editar).
-- Agua y muestreos siguen manuales: son mediciones, no dinero.
--
-- Se ejecuta una vez en el editor SQL de Supabase. No borra datos y se puede repetir.

-- Alimento: solo el que crea un descargo de bodega.
create or replace function public.feedings_only_from_issue() returns trigger
language plpgsql as $$
begin
  if new.issue_line_id is null then
    raise exception 'El alimento se registra con un descargo de bodega (productos y stock del ERP)';
  end if;
  return new;
end $$;
drop trigger if exists feedings_only_from_issue on public.feedings;
create trigger feedings_only_from_issue before insert on public.feedings
  for each row execute function public.feedings_only_from_issue();

-- Costos a mano: no se crean más. Los anteriores se pueden anular (update), no editar montos.
create or replace function public.expenses_no_manual() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    raise exception 'Los costos ya no se registran a mano: entran por el ERP (bodega, siembra y, más adelante, mano de obra y servicios)';
  end if;
  if (new.amount, new.cycle_id, new.date) is distinct from (old.amount, old.cycle_id, old.date) then
    raise exception 'Este costo es un registro manual histórico: solo se puede anular';
  end if;
  return new;
end $$;
drop trigger if exists expenses_no_manual on public.expenses;
create trigger expenses_no_manual before insert or update on public.expenses
  for each row execute function public.expenses_no_manual();

-- Movimientos manuales del libro de costos: no se crean más (los anteriores se pueden quitar).
create or replace function public.cost_movements_no_manual() returns trigger
language plpgsql as $$
begin
  if new.source_type = 'manual' then
    raise exception 'Los movimientos manuales del libro de costos ya no se permiten';
  end if;
  return new;
end $$;
drop trigger if exists cost_movements_no_manual on public.cost_movements;
create trigger cost_movements_no_manual before insert on public.cost_movements
  for each row execute function public.cost_movements_no_manual();

insert into public.schema_migrations (version, name) values ('0028', 'sin_registros_manuales') on conflict (version) do nothing;
