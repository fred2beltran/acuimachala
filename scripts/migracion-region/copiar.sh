#!/usr/bin/env bash
# Copia la base de Supabase de un proyecto a otro (cambio de región, Oregon → Virginia).
# Ver LEEME.md. Corre en Git Bash (Windows), Linux o macOS con pg_dump/psql 17 o más nuevos.
#
#   bash copiar.sh respaldo    # lee VIEJA y deja roles.sql, schema.sql y data.sql en ~/acuimachala-respaldos/respaldo-AAAAMMDD-HHMM
#   bash copiar.sh restaurar ~/acuimachala-respaldos/respaldo-AAAAMMDD-HHMM   # escribe ese respaldo en NUEVA (una sola transacción)
#   bash copiar.sh conteos     # cuenta filas por tabla en VIEJA y NUEVA y muestra las diferencias
#
# Las cadenas de conexión van en .env.migracion (no se sube a git):
#   VIEJA="postgresql://postgres.<ref-oregon>:<clave>@aws-0-us-west-2.pooler.supabase.com:5432/postgres"
#   NUEVA="postgresql://postgres.<ref-virginia>:<clave>@aws-0-us-east-1.pooler.supabase.com:5432/postgres"
# Usa la «Session pooler» de Supabase › Connect (sirve con internet IPv4; la directa es solo IPv6).
#
# Los comandos de volcado son los mismos que usa la CLI de Supabase (supabase db dump --dry-run, v3.5),
# sin necesitar Docker. Nunca escribe en VIEJA: solo la lee.
set -euo pipefail
cd "$(dirname "$0")"
[ -f .env.migracion ] || { echo "Falta .env.migracion (ver LEEME.md)"; exit 1; }
# shellcheck disable=SC1091
# Sin los \r de Windows (Bloc de notas guarda CRLF).
source <(tr -d '\r' < .env.migracion)

need17() {
  for t in pg_dump pg_dumpall psql; do
    command -v "$t" >/dev/null || { echo "No encuentro $t. Instala PostgreSQL 17 (solo herramientas de cliente)."; exit 1; }
  done
  local v; v=$(pg_dump --version | grep -oE '[0-9]+' | head -1)
  [ "$v" -ge "${PG_MIN:-17}" ] || { echo "pg_dump $v es viejo: Supabase usa Postgres 17. Instala las herramientas de PostgreSQL 17."; exit 1; }
}

RESERVED='anon|authenticated|authenticator|cli_login_.*|dashboard_user|pgbouncer|postgres|service_role|supabase_.*|pgsodium_keyholder|pgsodium_keyiduser|pgsodium_keymaker|pgtle_admin'
INTERNAL='information_schema|pg_*|_analytics|_realtime|_supavisor|auth|etl|extensions|pgbouncer|realtime|storage|supabase_functions|supabase_migrations|cron|dbdev|graphql|graphql_public|net|pgmq|pgsodium|pgsodium_masks|pgtle|repack|tiger|tiger_data|timescaledb_*|_timescaledb_*|topology|vault'
# storage: la app no guarda archivos, y el proyecto nuevo no deja escribir tablas internas como storage.buckets_vectors.
DATA_EXCL='storage|information_schema|pg_*|graphql|graphql_public|pgsodium|pgsodium_masks|pgtle|repack|tiger|tiger_data|timescaledb_*|_timescaledb_*|topology|vault|etl|extensions|pgbouncer|realtime|supabase_migrations|_analytics|_realtime|_supavisor'

dump_roles() {
  pg_dumpall --dbname "$VIEJA" --roles-only --role postgres --quote-all-identifiers --no-role-passwords --no-comments \
  | LC_ALL=C awk -v reserved_roles="$RESERVED" '
BEGIN { single_quote = sprintf("%c", 39) }
{
    line = $(0)
    if (quote == "" && line ~ ("^GRANT [A-Z ,]+ ON PARAMETER \".*\" TO \"(" reserved_roles ")\"([ ;]|$)"))
        $(0) = "-- " line
    print
    count = length(line)
    end = 0
    for (i = 1; i <= count; i++) {
        if (i > end) { chunk = substr(line, i, 1025); start = i; end = i + 1023 }
        char = substr(chunk, i - start + 1, 1)
        next_char = substr(chunk, i - start + 2, 1)
        if (quote != "") {
            if (char == quote) { if (next_char == quote) i++; else quote = "" }
        } else if (char == single_quote || char == "\"") quote = char
        else if (char == "-" && next_char == "-") break
    }
}' \
  | sed -E 's/^\\(un)?restrict .*$/-- &/' \
  | sed -E "s/^CREATE ROLE \"($RESERVED)\"/-- &/" \
  | sed -E "s/^ALTER ROLE \"($RESERVED)\"/-- &/" \
  | sed -E "s/ (NOSUPERUSER|NOREPLICATION)//g" \
  | sed -E "s/^-- (.* SET \"(pgaudit.*|pgrst.*|session_replication_role|statement_timeout|track_io_timing)\" .*)/\1/" \
  | sed -E "s/GRANT \".*\" TO \"($RESERVED)\"/-- &/" \
  | sed -E "/^--/d" | uniq
  echo "RESET ALL;"
}

dump_schema() {
  pg_dump --dbname "$VIEJA" --schema-only --quote-all-identifiers --role postgres --exclude-schema "$INTERNAL" \
  | sed -E 's/^\\(un)?restrict .*$/-- &/' \
  | sed -E 's/^CREATE SCHEMA "/CREATE SCHEMA IF NOT EXISTS "/' \
  | sed -E 's/^CREATE TABLE "/CREATE TABLE IF NOT EXISTS "/' \
  | sed -E 's/^CREATE SEQUENCE "/CREATE SEQUENCE IF NOT EXISTS "/' \
  | sed -E 's/^CREATE VIEW "/CREATE OR REPLACE VIEW "/' \
  | sed -E 's/^CREATE FUNCTION "/CREATE OR REPLACE FUNCTION "/' \
  | sed -E 's/^CREATE TRIGGER "/CREATE OR REPLACE TRIGGER "/' \
  | sed -E 's/^CREATE PUBLICATION "supabase_realtime/-- &/' \
  | sed -E 's/^CREATE EVENT TRIGGER /-- &/' \
  | sed -E 's/^         WHEN TAG IN /-- &/' \
  | sed -E 's/^   EXECUTE FUNCTION /-- &/' \
  | sed -E 's/^ALTER EVENT TRIGGER /-- &/' \
  | sed -E 's/^ALTER PUBLICATION "supabase_realtime_/-- &/' \
  | sed -E 's/^ALTER FOREIGN DATA WRAPPER (.+) OWNER TO /-- &/' \
  | sed -E 's/^ALTER DEFAULT PRIVILEGES FOR ROLE "supabase_admin"/-- &/' \
  | sed -E 's/^GRANT ALL ON FOREIGN DATA WRAPPER (.+) TO "postgres" WITH GRANT OPTION/-- &/' \
  | LC_ALL=C sed -E "s/^GRANT (.+) ON [A-Z ]+ \"($INTERNAL)\"[. ]/-- &/" \
  | LC_ALL=C sed -E "s/^REVOKE (.+) ON [A-Z ]+ \"($INTERNAL)\"[. ]/-- &/" \
  | sed -E 's/^(CREATE EXTENSION IF NOT EXISTS "pg_tle").+/\1;/' \
  | sed -E 's/^(CREATE EXTENSION IF NOT EXISTS "pgsodium").+/\1;/' \
  | sed -E 's/^(CREATE EXTENSION IF NOT EXISTS "pgmq").+/\1;/' \
  | sed -E 's/^COMMENT ON EXTENSION (.+)/-- &/' \
  | sed -E 's/^CREATE POLICY "cron_job_/-- &/' \
  | sed -E 's/^ALTER TABLE "cron"/-- &/' \
  | sed -E 's/^SET transaction_timeout = 0;/-- &/' \
  | sed -E "/^--/d"
}

dump_data() {
  printf 'SET session_replication_role = replica;\n\n'
  pg_dump --dbname "$VIEJA" --data-only --quote-all-identifiers --role postgres --exclude-schema "$DATA_EXCL" \
    --exclude-table auth.schema_migrations --exclude-table supabase_functions.migrations \
    --schema '*' \
  | sed -E 's/^\\(un)?restrict .*$/-- &/'
  echo "RESET ALL;"
}

conteos() { psql "$1" -X -q -A -t -F ' ' -f conteos.sql; }

case "${1:-}" in
  respaldo)
    need17
    # Fuera del repositorio: el respaldo lleva datos y usuarios y nunca debe ir a git.
    dir="${RESPALDOS:-$HOME/acuimachala-respaldos}/respaldo-$(date +%Y%m%d-%H%M)"; mkdir -p "$dir"
    echo "Leyendo VIEJA (solo lectura) → $dir"
    dump_roles  > "$dir/roles.sql"
    dump_schema > "$dir/schema.sql"
    dump_data   > "$dir/data.sql"
    conteos "$VIEJA" > "$dir/conteos-vieja.txt"
    ls -l "$dir"; echo "Listo: $dir";;
  restaurar)
    need17
    dir="${2:?Indica la carpeta del respaldo}"
    echo "Escribiendo $dir en NUEVA, en una sola transacción (si algo falla, no queda nada a medias)…"
    psql "$NUEVA" -X --single-transaction -v ON_ERROR_STOP=1 \
      -f "$dir/roles.sql" -f "$dir/schema.sql" -c 'SET session_replication_role = replica' -f "$dir/data.sql"
    conteos "$NUEVA" > "$dir/conteos-nueva.txt"
    if diff "$dir/conteos-vieja.txt" "$dir/conteos-nueva.txt"; then echo "OK: mismas filas en todas las tablas."; else echo "ATENCIÓN: hay tablas con distinto número de filas (arriba)."; exit 2; fi;;
  conteos)
    need17
    conteos "$VIEJA" > /tmp/c-vieja.txt; conteos "$NUEVA" > /tmp/c-nueva.txt
    diff /tmp/c-vieja.txt /tmp/c-nueva.txt && echo "OK: mismas filas en todas las tablas.";;
  *) sed -n '2,12p' "$0"; exit 1;;
esac
