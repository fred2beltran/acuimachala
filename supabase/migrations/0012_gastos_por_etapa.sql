-- 0012: los gastos y el alimento se registran en una ETAPA de la corrida, no en la corrida.
--
-- Corrige el error "El centro 1.12.001.2601 agrupa a otros; registra el costo en un centro hijo"
-- al guardar un gasto: la migración 0011 volvió a mandar el costo al centro de la corrida
-- (que desde la 0009 agrupa las etapas .10 a .90).
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0011. No borra datos.

-- Etapa elegida en el formulario de gasto (vacía = automática).
alter table public.expenses add column if not exists phase_code text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'expenses_etapa') then
    alter table public.expenses add constraint expenses_etapa
      check (phase_code is null or phase_code in ('10','20','30','40','50','90')) not valid;
  end if;
end $$;

-- Alimento: siempre a Engorde (30). Anulado: sale del libro. Número como documento.
create or replace function public.cost_on_feeding() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.companies where id = old.company_id) then
      perform public.cost_sync_source(old.company_id, 'feeding', old.id, null, 'ALIM', old.date, null, null, 0);
    end if;
    return null;
  end if;
  perform public.cost_sync_source(new.company_id, 'feeding', new.id, public.cost_stage(new.cycle_id, '30'),
    'ALIM', new.date, new.kg, 'kg', case when new.voided_at is null then new.cost else 0 end,
    case when new.doc_number is not null then 'ALI-' || lpad(new.doc_number::text, 6, '0') end, new.brand);
  return null;
end $$;

-- Gasto: a la etapa elegida; si no se eligió, Preparación (10) cuando es antes de la siembra
-- y Engorde (30) en los demás casos.
create or replace function public.cost_on_expense() returns trigger
language plpgsql security definer set search_path = public as $$
declare stage text; sown date;
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.companies where id = old.company_id) then
      perform public.cost_sync_source(old.company_id, 'expense', old.id, null, 'IND', old.date, null, null, 0);
    end if;
    return null;
  end if;
  stage := new.phase_code;
  if stage is null then
    select stocking_date into sown from public.cycles where id = new.cycle_id;
    stage := case when sown is not null and new.date < sown then '10' else '30' end;
  end if;
  perform public.cost_sync_source(new.company_id, 'expense', new.id, public.cost_stage(new.cycle_id, stage),
    public.cost_expense_element(new.category), new.date, new.quantity, new.unit,
    case when new.voided_at is null then new.amount else 0 end,
    coalesce(nullif(trim(new.invoice_number), ''), case when new.doc_number is not null then 'GAS-' || lpad(new.doc_number::text, 6, '0') end),
    coalesce(new.note, new.supplier));
  return null;
end $$;

-- Si algún movimiento de alimento o gasto quedó en el centro de una corrida, se pasa a su etapa.
do $$ declare r record; begin
  for r in
    select m.id, m.source_type, m.source_id from public.cost_movements m
      join public.cost_centers c on c.id = m.cost_center_id
     where m.source_type in ('feeding','expense') and c.cycle_id is not null and c.kind <> 'etapa'
  loop
    begin
      if r.source_type = 'feeding' then
        update public.feedings set cost = cost where id = r.source_id;
      else
        update public.expenses set amount = amount where id = r.source_id;
      end if;
    exception when others then
      raise notice 'No se movió el movimiento % (%): %', r.id, r.source_type, sqlerrm;  -- p. ej. período cerrado
    end;
  end loop;
end $$;
