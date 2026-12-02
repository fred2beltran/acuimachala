#!/usr/bin/env bash
# Prueba la migración y la seguridad por empresa en un Postgres local temporal.
set -euo pipefail
if [ "$(id -u)" = 0 ]; then exec su postgres -s /bin/bash -c "PGBIN=${PGBIN:-} bash $(realpath "$0")"; fi
DIR="$(cd "$(dirname "$0")" && pwd)"
PGBIN="${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin | tail -1)}"
TMP="$(mktemp -d)"; PORT="${PGPORT_TEST:-55432}"
trap '"$PGBIN/pg_ctl" -D "$TMP/data" stop -m fast >/dev/null 2>&1 || true; rm -rf "$TMP"' EXIT
"$PGBIN/initdb" -D "$TMP/data" -U postgres >/dev/null
"$PGBIN/pg_ctl" -D "$TMP/data" -o "-p $PORT -k $TMP -c listen_addresses=''" -l "$TMP/log" start >/dev/null
P="psql -h $TMP -p $PORT -U postgres -v ON_ERROR_STOP=1 -q"
$P -c "create database t" >/dev/null
$P -d t -f "$DIR/auth_stub.sql"
for f in "$DIR"/../migrations/*.sql; do $P -d t -f "$f"; done
$P -d t -f "$DIR/rls_test.sql"
$P -d t -f "$DIR/costos_test.sql"
$P -d t -f "$DIR/costos_fases_test.sql"
