-- Reiniciar la estructura de una empresa para volver a importarla desde el Excel del ERP.
-- NO es una migración: se ejecuta a mano en el editor SQL de Supabase.
--
-- PASO 1 · Revisa qué se va a borrar: ejecuta solo la consulta de "Vista previa" (selecciónala
--          y pulsa Run). No cambia nada.
-- PASO 2 · Si estás de acuerdo, cambia  confirmar text := 'NO'  por  'SI'  en el bloque de abajo
--          y ejecuta todo el archivo. Si algo falla, no se borra nada (todo va en una transacción).
--
-- BORRA (solo de la empresa elegida):
--   · Piscinas y todo lo registrado en ellas: ciclos/corridas, alimentación, calidad de agua,
--     muestreos, cosechas y gastos.
--   · Camaroneras, centros de costos (árbol completo), libro de costos, reglas y corridas de
--     prorrateo, cierres de mes y lotes de asientos generados.
-- CONSERVA:
--   · La empresa, sus usuarios y permisos.
--   · Elementos de costo, cuentas por elemento, plan de cuentas sincronizado, claves del ERP,
--     catálogo de etapas (10…90) y nombres de niveles.
-- Al final deja solo la raíz "1" del árbol, lista para importar el Excel de nuevo.

-- Vista previa ---------------------------------------------------------------------------
select c.name as empresa,
  (select count(*) from public.farms x where x.company_id = c.id)          as camaroneras,
  (select count(*) from public.ponds x where x.company_id = c.id)          as piscinas,
  (select count(*) from public.cycles x where x.company_id = c.id)         as ciclos,
  (select count(*) from public.feedings x where x.company_id = c.id)       as alimentaciones,
  (select count(*) from public.samplings x where x.company_id = c.id)      as muestreos,
  (select count(*) from public.water_readings x where x.company_id = c.id) as lecturas_agua,
  (select count(*) from public.harvests x where x.company_id = c.id)       as cosechas,
  (select count(*) from public.expenses x where x.company_id = c.id)       as gastos,
  (select count(*) from public.cost_centers x where x.company_id = c.id)   as centros_costo,
  (select count(*) from public.cost_movements x where x.company_id = c.id) as movimientos_costo,
  (select count(*) from public.journal_batches x where x.company_id = c.id) as lotes_asientos,
  (select count(*) from public.journal_batches x where x.company_id = c.id and x.status = 'contabilizado') as lotes_ya_contabilizados
from public.companies c order by c.name;

-- Borrado ----------------------------------------------------------------------------------
do $$
declare
  confirmar text := 'NO';   -- ← cambia a 'SI' para borrar
  empresa   text := null;   -- ← nombre exacto de la empresa; si hay una sola, déjalo en null
  cid uuid;
begin
  if confirmar <> 'SI' then
    raise exception 'No se borró nada. Revisa la vista previa y cambia confirmar a ''SI'' para borrar.';
  end if;
  if empresa is null then
    if (select count(*) from public.companies) <> 1 then
      raise exception 'Hay varias empresas: escribe el nombre exacto en la variable empresa.';
    end if;
    select id into cid from public.companies;
  else
    select id into cid from public.companies where name = empresa;
    if cid is null then raise exception 'No existe la empresa %', empresa; end if;
  end if;

  -- Los meses cerrados bloquean el libro; se libera solo dentro de esta transacción.
  alter table public.cost_movements disable trigger cost_movements_guard;
  perform set_config('acuimachala.restructure', '1', true);

  delete from public.journal_lines   where company_id = cid;
  delete from public.journal_batches where company_id = cid;
  delete from public.cost_movements  where company_id = cid;
  delete from public.allocation_rules where company_id = cid;
  delete from public.allocation_runs where company_id = cid;
  delete from public.cost_periods    where company_id = cid;
  delete from public.cost_centers    where company_id = cid;

  delete from public.feedings       where company_id = cid;
  delete from public.water_readings where company_id = cid;
  delete from public.samplings      where company_id = cid;
  delete from public.harvests       where company_id = cid;
  delete from public.expenses       where company_id = cid;
  delete from public.cycles         where company_id = cid;
  delete from public.ponds          where company_id = cid;
  delete from public.farms          where company_id = cid;

  -- Los triggers de arriba pudieron recrear centros o movimientos: se limpian de nuevo.
  delete from public.cost_movements where company_id = cid;
  delete from public.cost_centers   where company_id = cid;
  delete from public.farms          where company_id = cid;

  alter table public.cost_movements enable trigger cost_movements_guard;
  perform set_config('acuimachala.restructure', '', true);

  -- Raíz "1" y catálogos, listos para importar.
  perform public.cost_seed_company(cid);
  raise notice 'Estructura reiniciada. Ahora importa el Excel en Costos › Estructura del ERP.';
end $$;
