-- 0021: el estado "Activa" de la piscina sigue a su ciclo (corrida) abierto.
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0020. No borra datos y se puede repetir.
--
-- Antes se podía marcar una piscina como Activa a mano, sin siembra, y la lista mostraba
-- "Activa" junto a "Sin ciclo". Esto corrige los datos que ya quedaron así.

-- Activa sin ciclo abierto → En preparación.
update public.ponds p set status = 'preparacion'
where p.status = 'activa'
  and not exists (select 1 from public.cycles c where c.pond_id = p.id and c.closed_at is null);

-- Con ciclo abierto pero marcada En preparación o Seca → Activa.
update public.ponds p set status = 'activa'
where p.status <> 'activa'
  and exists (select 1 from public.cycles c where c.pond_id = p.id and c.closed_at is null);
