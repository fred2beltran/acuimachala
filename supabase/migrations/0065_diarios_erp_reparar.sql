-- 0065: repara diarios de movimientos que quedaron con el asiento de OTRO movimiento (Freddy, 2026-12-15).
-- La referencia de un movimiento era su documento («Siembra PISCINA 01»), que se repite entre camaroneras: la 2.ª
-- siembra encontró en el ERP el asiento de la 1.ª, la app la marcó «exportada» con ese código y nunca se grabó la suya.
-- Desde 0.54.1 la referencia lleva el id del movimiento. Aquí, en cada asiento de movimiento (todo menos descargos,
-- que van por lote) con más de un movimiento, se queda el primero que se envió (fecha, documento, alta) y los demás
-- vuelven a «pendiente de enviar». No toca el ERP: el siguiente envío graba su propio asiento. Repetible.
with sobran as (
  select e.id
    from (
      select e.id, row_number() over (partition by e.erp_journal_id order by e.date, e.doc, e.created_at, e.id) as n
        from public.accounting_entries e
        join public.erp_journals j on j.id = e.erp_journal_id
       where j.source <> 'descargo'
    ) e
   where e.n > 1
)
update public.accounting_entries a
   set exported_at = null, erp_journal_id = null
  from sobran
 where a.id = sobran.id;

insert into public.schema_migrations (version, name) values ('0065', 'diarios_erp_reparar') on conflict (version) do nothing;
