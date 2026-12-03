-- 0017: permisos de las tablas de 0014 (curva de referencia) y 0015 (conexiones).
--
-- En este proyecto de Supabase las tablas nuevas no quedan abiertas solas al usuario que
-- inicia sesión: hay que darle el permiso. Sin esto, Ajustes decía que faltaba la migración
-- aunque ya se hubiera ejecutado. Las reglas RLS siguen decidiendo quién ve cada fila
-- (la curva: miembros la leen y administradores la cambian; conexiones: solo administradores).
--
-- Se ejecuta una vez en el editor SQL de Supabase. No borra datos y se puede repetir.

grant select, insert, update, delete on public.growth_reference to authenticated;
grant select, insert, update, delete on public.db_connections to authenticated;

-- Que la API vea los permisos de inmediato.
notify pgrst, 'reload schema';
