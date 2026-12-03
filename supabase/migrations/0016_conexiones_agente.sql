-- 0016: conexiones por agente (túnel de Cloudflare).
--
-- Vercel no alcanza una IP de la red interna. En modo "agente", la app llama por HTTPS a un
-- agente que corre dentro de la red (carpeta agente/ del repositorio) y este abre la conexión.
-- La clave del agente y el secreto de Cloudflare Access se guardan cifrados como la contraseña.
--
-- Se ejecuta una vez en el editor SQL de Supabase, después de 0015. No borra datos.

alter table public.db_connections
  add column if not exists mode text not null default 'directa',
  add column if not exists agent_url text,
  add column if not exists agent_key_enc text,
  add column if not exists cf_access_client_id text,
  add column if not exists cf_access_secret_enc text;

alter table public.db_connections drop constraint if exists db_connections_mode_check;
alter table public.db_connections add constraint db_connections_mode_check check (
  mode = 'directa'
  or (mode = 'agente' and agent_url ~ '^https?://' and agent_key_enc is not null)
);
