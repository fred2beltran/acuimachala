#!/usr/bin/env bash
# Comprueba que la simulación (supabase/seed/simulacion_5_piscinas.sql) carga sobre las
# migraciones, que se puede volver a ejecutar y que deja al usuario como admin.
# Con --json imprime los ciclos con sus registros, para calcular indicadores.
set -euo pipefail
if [ "$(id -u)" = 0 ]; then exec su postgres -s /bin/bash -c "PGBIN=${PGBIN:-} bash $(realpath "$0") ${1:-}"; fi
DIR="$(cd "$(dirname "$0")" && pwd)"
PGBIN="${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin | tail -1)}"
TMP="$(mktemp -d)"; PORT="${PGPORT_TEST:-55433}"
trap '"$PGBIN/pg_ctl" -D "$TMP/data" stop -m fast >/dev/null 2>&1 || true; rm -rf "$TMP"' EXIT
"$PGBIN/initdb" -D "$TMP/data" -U postgres >/dev/null
"$PGBIN/pg_ctl" -D "$TMP/data" -o "-p $PORT -k $TMP -c listen_addresses=''" -l "$TMP/log" start >/dev/null
P="psql -h $TMP -p $PORT -U postgres -v ON_ERROR_STOP=1 -q"
$P -c "create database t" >/dev/null
$P -d t -f "$DIR/auth_stub.sql"
for f in "$DIR"/../migrations/*.sql; do $P -d t -f "$f"; done
$P -d t -c "insert into auth.users (id, email) values ('11111111-1111-1111-1111-111111111111', 'demo@ejemplo.com')"
$P -d t -f "$DIR/../seed/simulacion_5_piscinas.sql" >/dev/null
$P -d t -f "$DIR/../seed/simulacion_5_piscinas.sql" >/dev/null   # debe poder repetirse
$P -d t -At -c "do \$\$ begin
  if (select count(*) from public.ponds) <> 5 then raise exception 'esperaba 5 piscinas'; end if;
  if (select count(*) from public.cycles where closed_at is null) <> 4 then raise exception 'esperaba 4 ciclos abiertos'; end if;
  if (select count(*) from public.memberships where role = 'admin') <> 1 then raise exception 'el usuario no quedó como admin'; end if;
  raise notice 'OK: la simulación carga y se puede repetir';
end \$\$;"
if [ "${1:-}" = "--json" ]; then
  $P -d t -At -c "select json_agg(json_build_object('name', p.name, 'hectares', p.hectares, 'cycle', to_jsonb(c),
    'feedings',  (select coalesce(json_agg(f), '[]') from public.feedings f where f.cycle_id = c.id),
    'samplings', (select coalesce(json_agg(s), '[]') from public.samplings s where s.cycle_id = c.id),
    'harvests',  (select coalesce(json_agg(h), '[]') from public.harvests h where h.cycle_id = c.id),
    'expenses',  (select coalesce(json_agg(e), '[]') from public.expenses e where e.cycle_id = c.id)) order by p.name)
    from public.cycles c join public.ponds p on p.id = c.pond_id"
fi
