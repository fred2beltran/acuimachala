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
# 0039 (quita el prorrateo por reglas) va después de las pruebas que lo usan.
for f in "$DIR"/../migrations/*.sql; do case "$f" in *0039_*|*0040_*|*0041_*|*0042_*|*0043_*|*0044_*|*0046_*|*0047_*|*0048_*|*0049_*|*0050_*|*0051_*|*0052_*|*0053_*|*0054_*|*0055_*|*0056_*|*0057_*|*0058_*|*0059_*|*0060_*|*0061_*|*0062_*|*0063_*|*0064_*|*0065_*|*0066_*|*0067_*) continue;; esac; $P -d t -f "$f"; done
# Las pruebas anteriores a 0028 crean alimento, costos y movimientos a mano: se corren sin esos bloqueos.
$P -d t -c "alter table public.feedings disable trigger feedings_only_from_issue; alter table public.expenses disable trigger expenses_no_manual; alter table public.cost_movements disable trigger cost_movements_no_manual;"
$P -d t -f "$DIR/rls_test.sql"
$P -d t -f "$DIR/costos_test.sql"
$P -d t -f "$DIR/descargo_test.sql"
$P -d t -c "alter table public.feedings enable trigger feedings_only_from_issue; alter table public.expenses enable trigger expenses_no_manual; alter table public.cost_movements enable trigger cost_movements_no_manual;"
$P -d t -f "$DIR/coherencia_test.sql"
$P -d t -f "$DIR/codificacion_test.sql"
$P -d t -f "$DIR/precriaderos_test.sql"
# 0034 se puede repetir.
$P -d t -f "$DIR/../migrations/0034_precriaderos_transferencias.sql"
$P -d t -f "$DIR/indirectos_test.sql"
# 0035 se puede repetir.
$P -d t -f "$DIR/../migrations/0035_indirectos_camaronera.sql"
$P -d t -f "$DIR/indirectos_test.sql"
# 0036 y 0037 se pueden repetir (y deben volver a correrse si se repite 0034, que reescribe los checks de origen).
$P -d t -f "$DIR/../migrations/0036_prorratea_producto.sql"
$P -d t -f "$DIR/../migrations/0037_prorrateo_descargos.sql"
$P -d t -f "$DIR/../migrations/0038_prorrateo_contrapartida.sql"
$P -d t -f "$DIR/prorratea_test.sql"
$P -d t -f "$DIR/prorrateo_test.sql"
$P -d t -f "$DIR/../migrations/0039_quitar_prorrateo_por_reglas.sql"
$P -d t -f "$DIR/quitar_prorrateo_test.sql"
$P -d t -f "$DIR/../migrations/0039_quitar_prorrateo_por_reglas.sql"
# 0040 (crear cuenta con cédula del ERP); dos veces para ver que es repetible.
$P -d t -f "$DIR/../migrations/0040_registro_cedula_erp.sql"
$P -d t -f "$DIR/../migrations/0040_registro_cedula_erp.sql"
$P -d t -f "$DIR/registro_erp_test.sql"
# 0041 (centros de costo para el ERP); dos veces para ver que es repetible.
$P -d t -f "$DIR/../migrations/0041_centros_costo_erp.sql"
$P -d t -f "$DIR/../migrations/0041_centros_costo_erp.sql"
$P -d t -f "$DIR/centros_erp_test.sql"
# 0042 (descargos al ERP); dos veces para ver que es repetible.
$P -d t -f "$DIR/../migrations/0042_descargos_erp.sql"
$P -d t -f "$DIR/../migrations/0043_descargo_erp_grabado.sql"
$P -d t -f "$DIR/../migrations/0043_descargo_erp_grabado.sql"
$P -d t -f "$DIR/descargos_erp_test.sql"
# 0044 (costo recalculado por el ERP); dos veces para ver que es repetible.
$P -d t -f "$DIR/../migrations/0044_costo_erp_recalculado.sql"
$P -d t -f "$DIR/../migrations/0044_costo_erp_recalculado.sql"
$P -d t -f "$DIR/costo_erp_test.sql"
# 0046 (prorrateo a centros CIF); dos veces para ver que es repetible.
$P -d t -f "$DIR/../migrations/0046_prorrateo_cif.sql"
$P -d t -f "$DIR/../migrations/0046_prorrateo_cif.sql"
$P -d t -f "$DIR/prorrateo_cif_test.sql"
# 0047 (base en el prorrateo a CIF); dos veces para ver que es repetible.
$P -d t -f "$DIR/../migrations/0047_prorrateo_cif_base.sql"
$P -d t -f "$DIR/../migrations/0047_prorrateo_cif_base.sql"
$P -d t -f "$DIR/prorrateo_cif_base_test.sql"
# 0048 (costeo de la cosecha); dos veces para ver que es repetible.
$P -d t -f "$DIR/../migrations/0048_cosecha_costeo.sql"
$P -d t -f "$DIR/../migrations/0048_cosecha_costeo.sql"
$P -d t -f "$DIR/cosecha_test.sql"
# 0049 (cosecha al ERP como ingreso 005); dos veces para ver que es repetible.
$P -d t -f "$DIR/../migrations/0049_cosecha_ingreso_erp.sql"
$P -d t -f "$DIR/../migrations/0049_cosecha_ingreso_erp.sql"
$P -d t -f "$DIR/cosecha_erp_test.sql"
# 0050 (poner en la bitácora una cosecha que no entró); dos veces para ver que es repetible.
$P -d t -f "$DIR/../migrations/0050_cosecha_erp_estado.sql"
$P -d t -f "$DIR/../migrations/0050_cosecha_erp_estado.sql"
$P -d t -f "$DIR/cosecha_erp_estado_test.sql"
# 0051 (cuadre de producción con costos, solo lectura); dos veces para ver que es repetible.
$P -d t -f "$DIR/../migrations/0051_cuadre_produccion.sql"
$P -d t -f "$DIR/../migrations/0051_cuadre_produccion.sql"
$P -d t -f "$DIR/cuadre_test.sql"
# 0052 (costo desde el libro y diarios de cosecha por cuenta); dos veces para ver que es repetible.
$P -d t -f "$DIR/../migrations/0052_cuadre_por_cuenta.sql"
$P -d t -f "$DIR/../migrations/0052_cuadre_por_cuenta.sql"
$P -d t -f "$DIR/cuadre_por_cuenta_test.sql"
# 0053 (liquidación del CIF a las corridas); dos veces para ver que es repetible.
$P -d t -f "$DIR/../migrations/0053_liquidacion_cif.sql"
$P -d t -f "$DIR/../migrations/0053_liquidacion_cif.sql"
$P -d t -f "$DIR/liquidacion_cif_test.sql"
# 0054 (quita la liquidación de CIF; corre dos veces dentro de la prueba).
$P -d t -f "$DIR/quitar_liquidacion_test.sql"
# 0055 (prorrateo a corridas cerradas en el mes); dos veces para ver que es repetible.
$P -d t -f "$DIR/../migrations/0055_prorrateo_corridas_cerradas.sql"
$P -d t -f "$DIR/../migrations/0055_prorrateo_corridas_cerradas.sql"
$P -d t -f "$DIR/prorrateo_cerradas_test.sql"
# 0056 (todo descargo a piscina entra al activo biológico; corre dos veces dentro de la prueba).
$P -d t -f "$DIR/activo_biologico_test.sql"
# 0057 (CIF al activo a pedido y validación al cosechar; corre dos veces dentro de la prueba).
$P -d t -f "$DIR/cif_al_activo_test.sql"
# 0063 (diarios al ERP); dos veces para ver que es repetible.
$P -d t -f "$DIR/../migrations/0063_diarios_erp.sql"
$P -d t -f "$DIR/../migrations/0063_diarios_erp.sql"
$P -d t -f "$DIR/diarios_erp_test.sql"
$P -d t -f "$DIR/../migrations/0064_diarios_erp_info.sql"
$P -d t -f "$DIR/../migrations/0064_diarios_erp_info.sql"
$P -d t -f "$DIR/diarios_erp_test.sql"
# 0065 (repara movimientos con el asiento de otro); dos veces para ver que es repetible.
$P -d t -v migr="$DIR/../migrations/0065_diarios_erp_reparar.sql" -f "$DIR/diarios_erp_reparar_test.sql"
# 0066 (anular asientos); dos veces para ver que es repetible.
$P -d t -f "$DIR/../migrations/0066_anular_asiento.sql"
$P -d t -f "$DIR/../migrations/0066_anular_asiento.sql"
$P -d t -f "$DIR/anular_asiento_test.sql"
# 0067 (integración en línea o en lote); dos veces para ver que es repetible.
$P -d t -f "$DIR/../migrations/0067_integracion_linea_lote.sql"
$P -d t -f "$DIR/../migrations/0067_integracion_linea_lote.sql"
$P -d t -c "do \$\$ begin if exists (select 1 from inventory_settings where erp_asto_integracion->>'descargo' <> 'lote' or erp_asto_integracion->>'siembra' <> 'linea') then raise exception 'FALLO: integración por defecto'; end if; end \$\$;"
# Recodificación (0033) sobre datos con la codificación anterior; dos veces para ver que es repetible.
$P -c "create database t2" >/dev/null
$P -d t2 -f "$DIR/auth_stub.sql"
for f in "$DIR"/../migrations/*.sql; do case "$f" in *0033_*|*0034_*|*0035_*|*0036_*|*0037_*|*0038_*|*0039_*|*0040_*|*0041_*|*0042_*|*0043_*|*0044_*|*0046_*|*0047_*|*0048_*|*0049_*|*0050_*|*0051_*|*0052_*|*0053_*|*0054_*|*0055_*|*0056_*|*0057_*|*0058_*|*0059_*|*0060_*|*0061_*|*0062_*|*0063_*|*0064_*|*0065_*|*0066_*|*0067_*) continue;; esac; $P -d t2 -f "$f"; done
$P -d t2 -f "$DIR/recodificar_test.sql"
$P -d t2 -f "$DIR/../migrations/0033_codificacion_centros_costo.sql"
$P -d t2 -f "$DIR/recodificar_check.sql"
$P -d t2 -f "$DIR/../migrations/0033_codificacion_centros_costo.sql"
$P -d t2 -f "$DIR/recodificar_check.sql"
# 0034 sobre la base recodificada.
$P -d t2 -f "$DIR/../migrations/0034_precriaderos_transferencias.sql"
$P -d t2 -f "$DIR/../migrations/0035_indirectos_camaronera.sql"
$P -d t2 -f "$DIR/../migrations/0036_prorratea_producto.sql"
$P -d t2 -f "$DIR/../migrations/0037_prorrateo_descargos.sql"
$P -d t2 -f "$DIR/../migrations/0038_prorrateo_contrapartida.sql"
$P -d t2 -f "$DIR/../migrations/0039_quitar_prorrateo_por_reglas.sql"
$P -d t2 -f "$DIR/../migrations/0040_registro_cedula_erp.sql"
$P -d t2 -f "$DIR/../migrations/0041_centros_costo_erp.sql"
$P -d t2 -f "$DIR/../migrations/0042_descargos_erp.sql"
$P -d t2 -f "$DIR/../migrations/0043_descargo_erp_grabado.sql"
$P -d t2 -f "$DIR/../migrations/0044_costo_erp_recalculado.sql"
$P -d t2 -f "$DIR/../migrations/0046_prorrateo_cif.sql"
$P -d t2 -f "$DIR/../migrations/0047_prorrateo_cif_base.sql"
$P -d t2 -f "$DIR/../migrations/0048_cosecha_costeo.sql"
$P -d t2 -f "$DIR/../migrations/0049_cosecha_ingreso_erp.sql"
$P -d t2 -f "$DIR/../migrations/0050_cosecha_erp_estado.sql"
$P -d t2 -f "$DIR/../migrations/0051_cuadre_produccion.sql"
$P -d t2 -f "$DIR/../migrations/0052_cuadre_por_cuenta.sql"
$P -d t2 -f "$DIR/../migrations/0053_liquidacion_cif.sql"
$P -d t2 -f "$DIR/../migrations/0054_quitar_liquidacion_cif.sql"
$P -d t2 -f "$DIR/../migrations/0055_prorrateo_corridas_cerradas.sql"
$P -d t2 -f "$DIR/../migrations/0056_activo_biologico.sql"
$P -d t2 -f "$DIR/../migrations/0057_cif_al_activo.sql"
