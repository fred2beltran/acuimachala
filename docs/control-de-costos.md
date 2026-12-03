# Control de costos

Implementa la propuesta de control de costos (https://claude.ai/artifact/1uyBHTgqqMku48XuwAJRYa), fases 1 a 3: árbol de centros de costos, libro único, prorrateo, cierre mensual y puente al ERP. La fase 4 (NIC 41 a valor razonable y presupuesto) queda pendiente.

## Activarlo

1. Ejecuta en el editor SQL de Supabase, en orden: `0007_costos.sql`, `0008_fases_codigos_erp.sql` y `0009_estructura_5_niveles.sql` (carpeta `supabase/migrations`). No borran datos: crean las tablas, arman el árbol con las piscinas y ciclos que ya existen y copian al libro la alimentación, los gastos y el costo de larva registrados. La 0009 reacomoda lo que ya exista a los 5 niveles sin perder movimientos.
2. En la app, como administrador, entra a **Costos**, crea las camaroneras (o importa el Excel del ERP) y asigna cada piscina a la suya.

La pantalla de campo no cambia: alimentación, siembra y gastos del ciclo siguen igual y un trigger los copia al libro.

## Cómo funciona

- **Cinco niveles, con el código del ERP** (0009): `1` empresa › `1.12` camaronera › `1.12.001` piscina › `1.12.001.2601` corrida (año 26, corrida 01 de esa piscina en el año) › `1.12.001.2601.10` etapa. El código de la app (`path`) es el mismo del ERP. Las camaroneras son una tabla propia (`farms`) y cada piscina pertenece a una; piscinas, corridas y etapas se crean solas.
- **Libro único** (`cost_movements`): todo costo entra una vez, con centro, elemento, cantidad, unidad, monto sin IVA recuperable y documento. Solo los centros sin hijos reciben costos: las **etapas** de cada corrida y los centros de servicio (`1.12.901` a `905`). Camaronera, piscina y corrida solo suman.
- **Etapas**: `.10` Preparación, `.20` Siembra, `.30` Engorde, `.40` Cosecha, `.50` Cierre de corrida, `.90` Ajustes autorizados. La larva va a `.20`, la alimentación y los gastos del ciclo a `.30`, y lo registrado a mano a la etapa que se elija.
- **Elementos de costo**: larva, alimento, insumos, energía, combustible, mano de obra, preparación, mantenimiento, depreciación, otros indirectos, cosecha y administración central.
- **Preparación antes de sembrar**: lo que se gasta en una piscina seca (secado, encalado, reparación) antes de que exista la corrida se acumula en el centro transitorio `PREP` de la piscina y pasa a la etapa `.10` de la corrida al sembrar. No lleva código del ERP: siempre queda en cero al sembrar.
- **Prorrateo**: reglas con base hectáreas, hectáreas-día, kg de alimento, número de muestreos o porcentajes fijos. Corren en orden (método escalonado), elemento por elemento, hacia la etapa que diga la regla (por defecto `.30` Engorde) de las corridas activas del mes. Volver a correrlo reemplaza el anterior; también se puede reversar.
- **Cierre**: un mes cerrado no admite registros ni ediciones (ni en alimentación o gastos con esa fecha). Se reabre, salvo que ya esté contabilizado en el ERP.

## Estructura de centros del ERP

En **Costos → Estructura del ERP** se sube el Excel de centros de costos del ERP (Código, Centro de costos): crea las camaroneras que falten (`1.12` → camaronera 12), sus centros 9xx (`1.12.901` Administración … `905` Seguridad y servicios) y el catálogo de etapas. Con «Solo esta camaronera» (por ejemplo `12`) importa solo esa.

- La piscina toma el número al final de su nombre (`P7` → `007`). Si dos piscinas de la misma camaronera dan el mismo número, la segunda lleva un sufijo y hay que corregir su nombre.
- La corrida toma `AANN`: año de siembra y número de corrida de esa piscina en ese año.
- Al mover una piscina de camaronera (Costos → Editar, campo Camaronera) se mueven con ella sus corridas, etapas y costos, y sus códigos cambian solos.

### Qué cambió la 0009 respecto de la 0008

- Las fases eran un atributo del movimiento (`phase_code`) y el asiento armaba `corrida.fase`; ahora cada etapa es un centro de costos real y el asiento usa su código directamente.
- Las camaroneras eran agrupadores importados (`CAM12`); ahora son una entidad (`farms`) y su código interno es `12`.
- La raíz `EMP` pasa a ser `1` y los códigos internos son los del ERP (antes `EMP.P1.C202609`).
- Los sectores o granjas que se hubieran creado a mano se conservan bajo la raíz; los centros de servicio pasan bajo su camaronera.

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
| `GET /api/erp/cycles/{id}/cost` | Costo acumulado de la corrida (todas sus etapas), libras cosechadas, costo por libra y desglose por elemento y por etapa |

## Pruebas

- `lib/costos.test.ts`: suma de ramas, asientos, CSV y claves.
- `supabase/tests/costos_test.sql` (en `npm run test:db`): árbol, libro, prorrateo, preparación, cierre, lotes, seguridad entre empresas y API del ERP.

## Pendiente (fase 4 y decisiones de la empresa)

- Ajuste NIC 41 / sección 34 a valor razonable, presupuesto por corrida e indicadores de desvío.
- Compras desde el ERP para tomar el costo unitario real, y bases de prorrateo por biomasa o HP × horas (necesitan datos que la app aún no registra).
- Definir el ERP, el plan de cuentas y el marco contable (NIIF completas o PYMES) con el contador.
- Si el módulo de inventarios del ERP ya contabiliza las salidas de alimento a los centros de costo, desactivar el lote «Consumos» de alimento para no duplicarlo.
