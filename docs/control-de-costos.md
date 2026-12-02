# Control de costos

Implementa la propuesta de control de costos (https://claude.ai/artifact/1uyBHTgqqMku48XuwAJRYa), fases 1 a 3: árbol de centros de costos, libro único, prorrateo, cierre mensual y puente al ERP. La fase 4 (NIC 41 a valor razonable y presupuesto) queda pendiente.

## Activarlo

1. Ejecuta `supabase/migrations/0007_costos.sql` en el editor SQL de Supabase. No borra datos: crea las tablas, arma el árbol con las piscinas y ciclos que ya existen y copia al libro la alimentación, los gastos y el costo de larva registrados.
2. En la app, como administrador, entra a **Costos**.

3. Ejecuta también `supabase/migrations/0008_fases_codigos_erp.sql` (fases de la corrida y códigos del ERP).

La pantalla de campo no cambia: alimentación, siembra y gastos del ciclo siguen igual y un trigger los copia al libro.

## Cómo funciona

- **Árbol de n niveles.** Cada empresa tiene una raíz (`EMP`); cada piscina un nodo con su centro de **preparación** (`PREP`) y cada ciclo una **corrida** (`C202609`). Se agregan granjas, sectores o módulos como agrupadores y se mueven las piscinas debajo; el código completo (`EMP.G1.S2.P07.C202609`) se actualiza solo. Los nombres de los niveles son configurables.
- **Libro único** (`cost_movements`): todo costo entra una vez, con centro, elemento, cantidad, unidad, monto sin IVA recuperable y documento. Solo los centros sin hijos reciben costos; los agrupadores suman.
- **Elementos de costo**: larva, alimento, insumos, energía, combustible, mano de obra, preparación, mantenimiento, depreciación, otros indirectos, cosecha y administración central.
- **Preparación**: lo que se gasta en una piscina seca (secado, encalado, reparación) se acumula en su centro `PREP` y pasa a la corrida al sembrar.
- **Prorrateo**: reglas con base hectáreas, hectáreas-día, kg de alimento, número de muestreos o porcentajes fijos. Corren en orden (método escalonado), elemento por elemento, hacia las corridas activas del mes. Volver a correrlo reemplaza el anterior; también se puede reversar.
- **Cierre**: un mes cerrado no admite registros ni ediciones (ni en alimentación o gastos con esa fecha). Se reabre, salvo que ya esté contabilizado en el ERP.

## Estructura de centros del ERP (0008)

El ERP de la empresa usa `1` (camaroneras) > `1.12` (camaronera) > `1.12.001` (piscina) > `1.12.001.2601` (corrida 01-2026) > `.10` Preparación, `.20` Siembra, `.30` Engorde, `.40` Cosecha, `.50` Cierre de corrida, `.90` Ajustes autorizados; y `1.12.901` a `905` para administración, mantenimiento, bombeo y canales, laboratorio y calidad, y seguridad y servicios.

- En **Costos → Estructura del ERP** se sube ese Excel: crea las camaroneras (agrupadores) y sus centros 9xx con su código, y las fases.
- Con «Solo esta camaronera» (p. ej. `1.12`) la empresa de la app es esa camaronera y la raíz toma su código.
- Cada piscina toma `camaronera.NNN` (número al final de su nombre) y cada corrida `piscina.AANN` (año y número de corrida de esa piscina en el año). No cambia un código ya puesto ni repite uno.
- La corrida acumula el costo; cada movimiento lleva su **fase** (larva → 20, preparación traspasada → 10, el resto → 30, o la que se elija al registrar a mano) y el asiento usa `corrida.fase`.

## ERP (cualquiera)

La app no lleva la contabilidad: genera lotes de asientos cuadrados por período, cuenta y centro de costo, y el ERP los contabiliza.

- **Cuentas**: por elemento se define la cuenta del centro (activo biológico en proceso o gasto), la contrapartida (inventario, cuentas por pagar, nómina, depreciación acumulada) y, opcionalmente, una cuenta puente para centros de servicio, comunes y administrativos.
- **Lotes**: «Consumos» (cada costo contra su contrapartida) y «Prorrateo» (salida del centro de servicio y entrada en las corridas). Un lote solo se aprueba si cuadra y todas las líneas tienen cuenta; si el ERP sincronizó su plan de cuentas, también se valida contra él.
- **Sin API**: descarga el lote en CSV (`linea,fecha,cuenta,centro_costo,debe,haber,glosa`, punto decimal, UTF-8) o Excel, impórtalo y márcalo como contabilizado con el número de asiento.
- **Con API**: crea una clave de servicio en Cierre y ERP (se muestra una sola vez; se guarda solo su hash). Cabecera `Authorization: Bearer acm_…`.

| Ruta | Qué hace |
|---|---|
| `GET /api/erp/batches?status=aprobado` | Lotes listos, con sus líneas (`status` también: `borrador`, `enviado`, `contabilizado`, `error`, `todos`) |
| `POST /api/erp/batches/{id}/ack` | `{"idempotency_key","erp_document_id"}` o `{"idempotency_key","error"}`. Idempotente. Al contabilizar, el mes queda bloqueado |
| `PUT /api/erp/accounts` | Plan de cuentas: `[{"code","name","postable"}]` |
| `GET /api/erp/cost-centers` | Árbol de centros |
| `PUT /api/erp/cost-centers` | Código del ERP por centro: `[{"path","erp_code"}]` |
| `GET /api/erp/cycles/{id}/cost` | Costo acumulado, libras cosechadas, costo por libra y desglose por elemento |

## Pruebas

- `lib/costos.test.ts`: suma de ramas, asientos, CSV y claves.
- `supabase/tests/costos_test.sql` (en `npm run test:db`): árbol, libro, prorrateo, preparación, cierre, lotes, seguridad entre empresas y API del ERP.

## Pendiente (fase 4 y decisiones de la empresa)

- Ajuste NIC 41 / sección 34 a valor razonable, presupuesto por corrida e indicadores de desvío.
- Compras desde el ERP para tomar el costo unitario real, y bases de prorrateo por biomasa o HP × horas (necesitan datos que la app aún no registra).
- Definir el ERP, el plan de cuentas, los niveles reales (granja, sector…) y el marco contable (NIIF completas o PYMES) con el contador.
