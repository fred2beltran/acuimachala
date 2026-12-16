# Registro de cambios

Formato: una sección por versión, la más nueva arriba. Números `MAYOR.MENOR.PARCHE`:
- **PARCHE** (0.9.1): correcciones sin cambios de uso.
- **MENOR** (0.10.0): funciones nuevas o cambios de pantallas.
- **MAYOR** (1.0.0): entrada a producción y cambios que obligan a migrar datos o a cambiar la forma de trabajar.

Cada versión indica las migraciones de Supabase que trae. Se ejecutan en orden antes de usar la versión.


## 0.58.0 — sin publicar

Sin migración.

Freddy (2026-12-15): registrar en el celular, sobre todo descargos, muestreos y raleos.

- Descargo nuevo en el celular: la cabecera se pliega en una línea (fecha · bodega · camaronera) con «Cambiar»; el buscador sube al tope al tocarlo y la lista de productos va debajo, ya no queda escondida bajo el teclado. Al agregar un producto con la piscina ya puesta, se abre directo el teclado de la cantidad.
- Barra de abajo del descargo en el celular: total (líneas, kg, USD) + «Borrador» y «Grabar». Cancelar, Guardar y nuevo e Imprimir quedan en la computadora.
- Mientras se escribe (teclado abierto) se esconde la barra de navegación de abajo y las barras de Guardar dejan de estar fijas, para dar espacio.
- Bodega en el celular: resumen corto, solo «Buscar» a la vista (el resto en «Más filtros») y la tabla con N°, fecha, USD y estado.
- Muestreos y agua por piscina: piscina y estado en la misma línea, casillas más grandes.
- Raleo y cosecha final: ruta en una línea, libras y peso lado a lado y el botón Guardar siempre a la vista.
- En la computadora no cambia nada.
## 0.57.0 — sin publicar

Migración: `0067_integracion_linea_lote.sql`.

Freddy (2026-12-15): tabla de configuración para integrar cada movimiento en línea (movimiento de inventario y contable al mismo tiempo) o en lote (al registrar va el inventario; la parte contable la integra el usuario al cerrar el periodo o cuando lo requiera).

- Ajustes › Diarios en el ERP: tabla con cada tipo de movimiento, su integración (En línea / En lote) y su tipo de diario (saetidu). Por defecto, lo acordado: descargos en lote, lo demás en línea.
- En línea: el asiento va al ERP después del movimiento de inventario al registrar (descargo, siembra, cosecha, transferencia, prorrateo y valor razonable). En lote: un asiento por tipo y mes con «Enviar al ERP» en Diarios.
- Diarios y «Enviar pendientes al ERP» siguen la tabla (antes los descargos eran el único tipo en lote, fijo en el código).
## 0.56.1 — sin publicar

Sin migración.

- Diarios: la lista cabe en la pantalla sin barra horizontal; el texto largo se corta con «…» (al pasar el mouse se ve completo). Cada columna se agranda o achica arrastrando el borde derecho de su encabezado (doble clic la vuelve al ancho normal; con el teclado, flechas). El navegador recuerda los anchos y «Restablecer columnas» los deja como estaban (Freddy, 2026-12-15). Las tablas del panel lateral bajan de línea en vez de desplazarse.
- Componente nuevo `components/ColumnResize.tsx` (`useColumnWidths`, `ColResizer`, clase `.tabla-ajustable`) para usarlo en otras tablas.

## 0.56.0

Sin migración.

- Diarios contables rediseñados como listado (Freddy, 2026-12-15: pantalla más limpia, dinámica y fácil de entender). Arriba, el mes con flechas anterior/siguiente y cuatro tarjetas que también filtran: Diarios del mes (con el valor), Por enviar al ERP, En el ERP y Por revisar. Debajo, una sola lista con buscador (documento, piscina, asiento o valor, sin importar tildes), filtro por tipo, vista por **Diarios** (el descargo del mes es una fila) o por **Movimientos** (cada descargo por separado) y orden por fecha, diario o valor. Cada fila dice su estado y, si hay que revisarla, el motivo (faltan cuentas, no cuadra, asiento no mayorizado en el ERP).
- Al pulsar una fila se abre su detalle en un panel lateral más ancho: asiento del ERP, Vista previa / Enviar / Anular, Excel, líneas del diario y, en el descargo del mes, los movimientos que lo forman. El resultado de cada acción sale dentro de ese panel.
- «Enviar N al ERP» y «Vista previa» envían en un paso todo lo pendiente del mes (el diario de descargos y cada movimiento). Actualizar diarios, Excel del mes, Consultar en el ERP y Cuentas contables pasan al menú «Más». Los filtros se mantienen al volver de una acción.
- En el celular, cada fila muestra estado y valor debajo del documento, y las líneas del diario llevan el centro de costo bajo la cuenta.

## 0.55.2

Sin migración.

- Diarios: el resultado de «Vista previa en el ERP», «Enviar al ERP», «Anular en el ERP» y «Marcar como exportado» sale dentro del diario o movimiento donde se pulsó, y la página baja (o sube) hasta él. Antes salía arriba de todo y, con la página abajo, no se veía (Freddy, 2026-12-15). Si se repite la misma acción, vuelve a ir hasta el aviso.

## 0.55.1

Agente 1.13.1, sin migración.

- El agente 1.13.0 no arrancaba: `anularParams` se importaba dos veces en `agente.mjs` (de `asientos.mjs` y de `movimientos-inventario.mjs`) y Node daba SyntaxError. El de asientos ahora se importa como `anularAsientoParams` (lo encontró la revisión en el equipo de Freddy).
- Nueva prueba: cada `.mjs` del agente pasa `node --check` y `agente.mjs` se importa con Node (vitest no detectaba el error).

## 0.55.0

Migración: `0066_anular_asiento.sql`. Agente 1.13.0 (`grants_1.13.sql`).

Freddy (2026-12-15): se requiere la opción de anulación de los asientos que la app grabó en el ERP.

- Diarios: cada asiento del ERP tiene «Vista previa de anulación» y, con el envío Activo, «Anular en el ERP» (con confirmación, solo administración).
- Agente `/v1/anular-asiento`, como la ruta B del ERP (PHP de Freddy): solo asientos de la app, con ejercicio abierto y periodo sin cerrar; respaldo en `saeasto_an`/`saedasi_an`, detalle en cero, asiento `AN` con valor 0, usuario y fecha de modificación. A diferencia del ERP, el comprobante de inventario no se anula: vuelve a `'1'` (sin asiento) para contabilizarlo de nuevo o anularlo aparte.
- En la app el asiento queda «Anulado» (tarjeta en rojo) y sus movimientos vuelven a «pendiente de enviar»; al reenviar se graba un asiento nuevo. El agente ya no toma un asiento anulado como «ya estaba».

## 0.54.1

Migración: `0065_diarios_erp_reparar.sql`.

Freddy (2026-12-15): el asiento 0101200000002 aparecía en dos siembras distintas (CAM 12 Piscina 01 y CAM 22 PISCINA 01).

- Causa: la referencia del diario de un movimiento era solo su documento («Siembra PISCINA 01»), que se repite entre camaroneras. Al enviar la 2.ª siembra, el agente encontró en el ERP el asiento de la 1.ª, respondió «ya estaba» y la app la marcó exportada con ese código: su asiento nunca se grabó ni se mayorizó su egreso.
- Ahora la referencia lleva el id del movimiento, así cada movimiento tiene su propio asiento.
- 0065 devuelve a «pendiente de enviar» los movimientos que quedaron con el asiento de otro (deja el primero que se envió). No toca el ERP; el siguiente envío graba su asiento.
- En los diarios por movimiento ya no se muestra «parte n» (es un número interno; solo tiene sentido en el diario de descargos por lote).

## 0.54.0

Freddy (2026-12-15): la información del ERP se requiere en todos los tipos de diario, y las siembras separadas 1 a 1 en la app y en el ERP. Sin migración.

- Diarios: siembras, cosechas, prorrateos y los demás movimientos se muestran como un diario por movimiento, cada uno con su tarjeta del asiento en el ERP (código, tipo, fecha, estado, valor, líneas, quién lo grabó y movimientos de inventario mayorizados), sus líneas y su botón de envío si falta. Los descargos de bodega siguen en un diario por mes.
- Los asientos grabados antes de guardar la información del ERP se consultan solos una vez (solo lectura) y quedan guardados; ya no aparece «0 movimientos mayorizados» cuando el dato no se conoce.

## 0.53.0

Freddy (2026-12-15): en Diarios hace falta ver la información del ERP: qué diario quedó registrado, con qué código, en qué fecha y lo importante para el usuario.

- **Cada diario enviado muestra su asiento del ERP:** código, tipo de diario con su nombre (por ejemplo 010 · INVENTARIOS - EGRESOS), fecha del asiento, estado (Mayorizado, Pendiente o Anulado; en rojo si no está mayorizado), valor, número de líneas, movimientos de inventario que dejó mayorizados, y quién y cuándo lo grabó (hora de Ecuador). En el lote mensual de descargos aparece bajo el diario; en los de un movimiento, en el detalle del movimiento, y su código en la tabla.
- **Consultar en el ERP:** lee en vivo, en solo lectura, cómo están hoy los asientos del mes en el ERP (por si alguien los anuló o cambió allá) y lo guarda.
- Agente 1.12.0: el asiento devuelve esa información al grabarse y la ruta nueva `/v1/asientos-estado` la consulta. No hacen falta permisos nuevos.

Migraciones: `0064_diarios_erp_info.sql`.

## 0.52.1 — sin publicar

- Agente 1.11.1: en `saesecu` el ERP guarda el código completo del asiento (tipo + mes + 8 dígitos) en `secu_asi_comp` y `secu_dia_comp`, los dos iguales (consulta de Freddy del 2026-12-15). El agente guarda ahora el código en los dos; antes `secu_dia_comp` solo sumaba 1 a su propio valor y podía quedar distinto.

Sin migraciones.

## 0.52.0 — sin publicar

Freddy (2026-12-15): insertar los diarios contables en el ERP de la forma más transparente posible, sin pasar por Excel.

- **Descargos de bodega: un asiento por mes** (Diarios › Enviar al ERP), con fecha del último día. Si después entran más descargos de ese mes, van como parte 2, 3…, solo con lo que faltaba.
- **Siembra, cosecha, prorrateo y lo demás: un asiento por movimiento**, con su fecha y documento, que entra al ERP en el momento de registrarlo (la siembra y la cosecha, después de su egreso/ingreso de inventario). En Diarios, «Enviar pendientes al ERP» y, en cada movimiento, «Enviar al ERP» para lo que haya quedado pendiente.
- Igual que la mayorización del ERP: cabecera en `saeasto` (MY) y una línea por cuenta y centro de costo en `saedasi`, en una transacción; número del asiento con el secuencial de `saesecu` (tipo + mes + 8 dígitos). Los egresos C001 e ingresos 005 que contabiliza quedan mayorizados en el ERP (`minv_est_minv` M y `minv_comp_cont`), así el ERP no los contabiliza otra vez. Si el movimiento de inventario aún no entró al ERP, el asiento espera.
- **Vista previa en el ERP:** revisa sin escribir que cuadre, que existan las cuentas y los centros de costo, que el ejercicio y el periodo estén abiertos y qué número tomaría. Un asiento no se graba dos veces (referencia de la app al inicio de `asto_det_asto`).
- **Ajustes › Diarios en el ERP:** modo (apagado, vista previa, activo; empieza en vista previa), estado del asiento y tipo de diario por movimiento: egresos 010, ingresos 009 (Freddy); 051 para lo que no es inventario. Apagado, Diarios sigue con «Marcar como exportado».
- Agente 1.11.0: ruta `/v1/asiento` (`agente/asientos.mjs`) y permisos nuevos en `agente/grants_1.11.sql`.

Migraciones: `0063_diarios_erp.sql`.

## 0.51.0 — sin publicar

Freddy (2026-12-14): los CIF se registran en los centros 901–905 con el prorrateo de descargos, se pasan al activo biológico cuando el usuario lo pide, y al cosechar se valida que todo esté prorrateado.

- **Costos › Prorrateo › Pasar CIF al activo biológico** (documento CIF-000001): camaronera, fecha y base (hectáreas-día del mes por defecto). El saldo de 901–905 pasa a la etapa 30 de las corridas de piscina en cultivo en el mes. Diario: Debe 1.2.03.01.001 con el centro de cada corrida / Haber la cuenta por la que entró el costo al centro CIF. Se puede anular con el mes abierto.
- **Validación al cosechar:** no se registra una cosecha si su camaronera tiene, hasta la fecha de la cosecha, descargos sin prorratear o saldo en los centros 901–905. El mensaje dice qué falta y dónde hacerlo.
- Cuadre: «CIF aún en 901–905» indica pasarlos al activo biológico.

Migraciones: `0057_cif_al_activo.sql`.

## 0.50.0 — sin publicar

Cambio integral (Freddy, 2026-12-14): todo costo directo e indirecto de la corrida es activo biológico y al cosechar pasa a inventario de camarón; el diario de cosecha y el ingreso 005 siguen el mismo patrón.

- **Descargo a piscina y siembra: Debe 1.2.03.01.001** (animales vivos en crecimiento, con el centro de la corrida) para todo producto, también insumos; el haber sigue siendo el inventario del producto. Antes los insumos iban a la cuenta de gasto del producto (5.1.01.04.022) con el centro de la corrida. El descargo sin piscina (Prorratea) no cambia: su prorrateo a corridas lo pasa a 1.2.03.01.001.
- La cosecha acredita entonces solo 1.2.03.01.001: el diario de cosecha es Debe inventario de camarón / Haber activo biológico.
- **Cuadre › Del activo biológico al inventario de camarón:** activo biológico cargado = inventario por cosechas + mortalidad anormal + ajuste de cierre + saldo en piscinas; inventario = diarios de cosecha = ingresos 005; y los CIF que aún estén en 901–905 (sin prorratear a corridas).
- La migración rearma los diarios no exportados de descargos, siembras, cosechas y ajustes. Los exportados no se tocan.

Migraciones: `0056_activo_biologico.sql`.

## 0.49.0 — sin publicar

Los diarios de cosecha no tenían los CIF: los prorrateos se habían hecho a los centros 901–905, que ninguna cosecha recoge. Freddy eligió (2026-12-14) prorratear directo a las corridas, con el único prorrateo que existe, el de descargos.

- **Prorrateo «Va a: Corridas» también a corridas cerradas en el mes** (etapa 30; con hectáreas-día o días cuentan hasta su cierre). La corrida aparece como «cerrada dd/mm/aaaa».
- Al prorratear o anular, una corrida cerrada o con cosecha final se vuelve a valorar: el costo entra a la cosecha final y a su diario si no está en el ERP; si ya está en el ERP, va al ajuste de cierre (5.1.01.01.001).
- Para llevar los CIF a las cosechas: en Costos › Prorrateo anular cada prorrateo a CIF y prorratear de nuevo con «Va a: Corridas» y una fecha del mes en que las corridas estuvieron en cultivo.

Migraciones: `0055_prorrateo_corridas_cerradas.sql`.

## 0.48.1 — sin publicar

- **Cuadre › Resumen:** «Costo total» = costos directos de las corridas + indirectos CIF (901–905) ya prorrateados (10.248,68), con el desglose. Antes decía «Costo cargado … e indirectos» pero mostraba solo lo directo (Freddy, 2026-12-14). Con una piscina elegida se muestra el costo directo. Sin migración.

## 0.48.0 — sin publicar

Freddy (2026-12-14): los prorrateos ya están hechos y repartidos a los centros de costo; no debe haber otro prorrateo.

- **Se quita «Liquidar CIF a las corridas»** (0.47.0): era un segundo reparto de lo ya prorrateado. La migración borra las liquidaciones que se hayan hecho, sus movimientos y su diario LCI (si ya se exportó, queda anulado), vuelve a calcular las cosechas y cierres que tocaron, y elimina sus tablas y funciones. El único prorrateo es el de descargos, en Costos › Prorrateo.
- **Cuadre de producción › Libro de costos por camaronera:** costo de la camaronera = directos de sus corridas + indirectos ya prorrateados a sus centros 901–905 (+ pre-criaderos u otros centros si los hay). El total es el mismo libro que muestra Costos (10.248,68), sin diferencias. Cada camaronera en la tabla por corrida muestra también sus indirectos.

Migraciones: `0054_quitar_liquidacion_cif.sql` (después de 0052; sirve con o sin 0053).

## 0.47.0 — sin publicar

Correcciones para que la producción cuadre con los costos (Freddy, 2026-12-14: «no deben existir diferencias»).

- **Diario de cosecha, mortalidad y cierre por cuenta:** cada etapa se acredita en las mismas cuentas por las que entró su costo al centro (por ejemplo 1.2.03.01.001 del balanceado y la larva, 5.1.01.04.022 de los insumos, 1.2.03.01.002 de la recepción de juveniles), en proporción a lo que cargó cada una. Antes todo salía de 1.2.03.01.001: los insumos dejaban esa cuenta en negativo y la de gasto sin liquidar.
- **Cosechas históricas anuladas:** su diario ahora también se anula. Antes quedaba «listo» y sumaba al inventario de camarón cosechado.
- **Costo de la corrida desde el libro de costos** en Producción, la ficha y los indicadores: ahora incluye los insumos de bodega y la preparación (antes quedaban fuera y el costo por libra salía más bajo).
- **Cuadre de producción:** compara el libro con los diarios en todas las cuentas de la corrida y muestra **Fuera de las corridas** (pre-criaderos sin transferir y costos de la camaronera sin liquidar), para llegar al total del libro.
- **Liquidar CIF a las corridas** en Costos › Prorrateo (regla de Freddy: costos directos + indirectos = costo de la corrida): el saldo de los centros 901–905 de una camaronera pasa a la etapa 30 de las corridas en cultivo en el mes, por hectáreas-día (u otra base). Corrida abierta: lo lleva su próxima cosecha; corrida cerrada: va al ajuste de cierre (5.1.01.01.001). Diario LCI: Debe 1.2.03.01.001 con el centro de cada corrida / Haber las cuentas por las que entró el costo al centro CIF. Se puede anular con el mes abierto.

Migraciones: `0052_cuadre_por_cuenta.sql` (rearma los diarios no exportados de cosechas y ajustes; los ya exportados no se tocan) y luego `0053_liquidacion_cif.sql`.

## 0.46.0 — sin publicar

**Cuadre de producción** en Administración › Costos y contabilidad (pedido de Freddy, 2026-12-14): la producción de camarón contra los costos que generó, por camaronera, piscina y corrida, con los mismos filtros de Producción y Excel.

- Por corrida debe cumplirse: **costo cargado** (larva y juveniles, alimento, insumos, indirectos) = **llevado a las cosechas** + **mortalidad anormal y ajuste de cierre** + **saldo en la piscina**. Una corrida cerrada queda con saldo cero.
- El saldo del libro de costos se compara con el de los **diarios** (debe − haber en 1.2.03.01.001 con los centros de la corrida): si difieren, falta o sobra un diario.
- Cada cosecha: su costo = sus líneas por etapa = el debe de su **diario** = el valor de su **ingreso 005 en el ERP**, y las mismas libras.
- Aviso si Producción muestra otro costo que el libro, si hay diarios incompletos o cosechas históricas sin costo.
- Sección «Qué no cuadra» con cada diferencia y su monto; costo por libra de lo cosechado.

Migraciones: `0051_cuadre_produccion.sql` (función de solo lectura `cuadre_corridas` y un índice; no cambia datos).

## 0.45.0 — sin publicar

**Registrar › Cosechas** con un diseño más limpio y que cambia según lo que se elige (pedido de Freddy, 2026-12-14).

- Primero se elige el tipo: **Raleo** o **Cosecha final**, en dos opciones grandes. Después aparecen solo los campos de ese tipo, en bloques **Pesca** y **Despacho** (la población antes del raleo solo sale en el raleo). La presentación se elige con Entero / Cola.
- Al lado de las libras la app calcula animales cosechados, el % que se saca (raleo), la supervivencia final (final), libras por hectárea y venta estimada.
- Si la corrida **ya tiene cosecha final** (guardada o en el teléfono por enviar), no hay formulario: se dice el número, la fecha y las libras de esa cosecha, con los botones **Cerrar la corrida** y **Ver la corrida**. Tras subir una cosecha la pantalla se pone al día sola.
- Menos texto: las ayudas bajo las casillas de los registros (cosechas, agua, muestreos) se ocultan con el **modo explicativo** apagado. La señal se muestra como una etiqueta («Con señal», «Sin señal · 2 en el teléfono») y «Pendientes de enviar» solo aparece si hay algo por enviar.

Sin migraciones.

## 0.44.0 — sin publicar

La cosecha dice siempre si llegó al ERP y, si no, por qué (Freddy, 2026-12-14: COS-000007 no se registró en el ERP y la app no avisó).

- **Registrar › Cosechas** ahora envía la cosecha al ERP al subirla. Antes solo la mandaba el formulario de la corrida: la registrada desde Registrar se quedaba «pendiente» en la bitácora sin enviarse ni avisar.
- Al guardar o corregir una cosecha, el envío al ERP corre en ese momento y el aviso dice el resultado: grabada (con transacción, número y comprobante) o «se guardó, pero no entró al ERP» con el motivo (vista previa, apagado, sin conexión, error del ERP, agente viejo).
- **Costo de las cosechas** (corrida, administración): cada cosecha muestra su estado en el ERP con el motivo: no entró a la bitácora, sin costo, no enviada por modo vista previa o apagado, error, grabada o anulada. Botones **Enviar al ERP** (pendiente, error o fuera de la bitácora) y **Estado en el ERP**, que lee el comprobante 005 en el ERP (pendiente de contabilizar, contabilizado o anulado; solo lectura, agente 1.7 o más).
- Sin conexión al ERP el motivo queda en la bitácora de cada movimiento (antes se perdía y seguía «pendiente»).

Migraciones: `0050_cosecha_erp_estado.sql` (función `erp_inv_harvest_enqueue`: pone en la bitácora una cosecha que no entró, por ejemplo una registrada antes de 0049). Sin ella todo lo demás funciona, salvo enviar una cosecha que no está en la bitácora.

## 0.43.0 — sin publicar

Nueva opción **Producción** en el menú (bloque Piscinas, también en «Más» del celular): lo producido por cada camaronera y piscina y los índices de control (pedido de Freddy, 2026-12-12).

- Filtros por camaronera, piscina (agrupadas por camaronera), corridas (todas, en curso, cerradas en el período) y fechas (por defecto, desde el 1 de enero).
- **Lo cosechado** en el período: libras totales, entero y cola, raleos y finales, peso promedio y talla de lo cosechado, libras en pie hoy y, para la administración, costo por libra cosechada (costo valorado de las cosechas, migración 0048).
- **Índices de las corridas cerradas** por camaronera y total: días de cultivo, supervivencia, peso, crecimiento semanal, FCR, libras, lb/ha, lb/ha/día y (administración) costo por libra. Ponderados por corrida, no promedio de promedios.
- **Corridas por piscina**, agrupadas por camaronera: los mismos índices por corrida, densidad, en pie y entero/cola; la fila abre la corrida.
- **Cosechas del período** con número, tipo, presentación, libras, peso, talla y (administración) costo por libra.
- Botón «+» en cada columna con qué es y cómo se calcula (lb/ha/día, días de cultivo, peso y talla cosechados, crecimiento de la corrida, costo por libra cosechada son nuevos).
- **Descargar Excel** con tres hojas (cerradas por camaronera, corridas y cosechas) y los mismos filtros.
- Sin migración.

## 0.42.1 — sin publicar

- **Anular una cosecha** a la vista: botón **Anular** en cada cosecha del panel Costo de las cosechas de la ficha de la corrida (administración). Abre la cosecha en Historial con «Anular cosecha» y su motivo. Se anulan su costo y su diario, y el costo vuelve a la corrida (las cosechas siguientes se revaloran). Si ya está en el ERP, la app la anula primero allá; solo se puede si allá sigue pendiente de contabilizar y el camarón sigue en la bodega. Una cosecha en el ERP ya no muestra el formulario de corrección, y una anulada también en el ERP no se reactiva.
- Sin migración.

## 0.42.0 — sin publicar

La **cosecha entra al ERP** como ingreso de producción (pedido de Freddy, 2026-12-12). Requiere el agente **1.10**.

- Cada cosecha nueva, ya valorada, se graba en el ERP como **ingreso 005 «Ingresos de producción»** a la **bodega 4 Productos terminados**: cabecera en `saeminv` y una línea en `saedmov` con las libras de la pesca, el costo de la corrida que se lleva la cosecha, el centro de costo **.40** y la cuenta de inventario (**1.1.07.01.001** entero / **1.1.07.01.002** cola). Producto **001-VTA-CAM-CAM-0001** (entero) o **001-VTA-CAM-CAM-0002** (cola). Secuencial de `saedefi` tipo 0, kardex tipo **I**, suma el stock en `saeprbo` y recalcula su costo promedio. El ERP no genera el asiento: el diario sigue en la app.
- Una vez en el ERP la cosecha no se cambia y su costo queda fijo (no se vuelve a valorar). Anularla la anula primero en el ERP, solo si sigue pendiente de contabilizar allá y el camarón aún está en la bodega.
- **Ajustes › Cosecha en el ERP**: modo propio (empieza en **vista previa**), transacción, bodega y productos entero y cola (el producto camarón sale de Descargo de bodega). Bodega › En el ERP muestra las cosechas en la bitácora y su vista previa; la ficha de la corrida, el estado del ingreso de cada cosecha.
- El costo de las cosechas no se relee del ERP (lo pone la app).
- Migración: `0049_cosecha_ingreso_erp.sql` (después de la 0048). Agente: `1.10.0` (rutas `/v1/ingreso-inventario` y `/v1/anular-ingreso`; permiso `UPDATE (prbo_dis_prod, prbo_uco_prod)` en `saeprbo`).

## 0.41.0 — sin publicar

Costeo de la **cosecha** y su diario contable, según la propuesta que aprobó Freddy el 2026-12-11.

- **Raleo valorado el mismo día**: se lleva el saldo de cada etapa de la corrida por el % de la biomasa que sale (libras ÷ población × peso; la población se escribe o sale del último muestreo) y todo lo cargado a **.40 Cosecha** hasta ese día. La **cosecha final** se lleva todo lo que queda (la mortalidad normal la absorbe el camarón cosechado). Una sola final por corrida y ningún raleo después de ella.
- **Diario de cosecha por etapa**: Debe inventario de camarón **entero 1.1.07.01.001** o **cola 1.1.07.01.002** con el centro .40 / Haber **1.2.03.01.001** con el centro de cada etapa (.10, .20, .30, .40…), así cada centro queda en cero.
- **Mortalidad anormal** (solo administración, en Cosechar): % de animales perdidos × saldo de la corrida; diario Debe **5.1.03.01.001** con el centro .90 / Haber 1.2.03.01.001 por etapa. Se puede anular.
- **Ajuste de cierre** automático al cerrar la corrida: lo que llegó después de la final va a **5.1.01.01.001 COSTO DE VENTAS CAMARÓN ENTERO** (con el centro .50); sin cosecha final, a mortalidad anormal. Al reabrir se anula.
- Formulario de cosecha: tipo y presentación obligatorios, población antes del raleo, «Cosecha de emergencia» y el precio pasa a ser estimado (solo indicadores). Aviso antes de la final si hay descargos por prorratear o saldo en indirectos 901–905.
- Descargo de bodega: un insumo (hielo, metabisulfito, gavetas) puede ir a **40 Cosecha** de una piscina sembrada.
- Ficha de la corrida: panel **Costo de las cosechas** (cada cosecha, mortalidad y cierre con su costo y costo por libra). Excel del ciclo con el costo de cada cosecha.
- Cuentas contables: bloque **Cosecha y cierre de la corrida** con las cinco cuentas. Diarios contables: tipo nuevo **Mortalidad y cierre de corrida**.
- Las cosechas anteriores quedan como histórico: no se vuelven a valorar ni se rearman sus diarios.
- Migración: `0048_cosecha_costeo.sql` (después de la 0047).

## 0.40.0 — sin publicar

- Prorrateo a **costos indirectos (CIF)**: ahora también se elige la **Base** (hectáreas, hectáreas-día, días de corrida, kg de alimento, muestreos o partes iguales). Como un centro CIF no tiene piscinas propias, la base se mide en la camaronera de cada centro (sus corridas abiertas, del mes hasta la fecha): entre camaroneras pesa la base y entre centros de una misma camaronera el reparto queda igual. La tabla muestra la base de cada camaronera y el diario y el historial dicen la base usada.
- Migración: `0047_prorrateo_cif_base.sql` (después de la 0046).

## 0.39.1 — sin publicar

- Prorrateo: al elegir **«Va a: Costos indirectos CIF»** (o cambiar la camaronera) la pantalla se actualiza sola y muestra enseguida los centros CIF de nivel 5 (por ejemplo CAM 12. MANTENIMIENTO, CAM 12. BOMBEO Y CANALES). Antes seguía mostrando las piscinas hasta pulsar «Ver reparto».

Sin migración nueva (necesita 0046).

## 0.39.0 — sin publicar

Costos › Prorrateo también reparte a los **centros de costos indirectos (CIF)** (Freddy, 2026-12-10).

- Nuevo campo **«Va a»**: *Corridas (piscinas)*, como hasta ahora, o *Costos indirectos CIF (901 a 905)*.
- Con CIF se marcan uno o varios centros de la camaronera (último nivel 1.NN.90X.0001.01) y el valor se reparte en partes iguales. El costo queda en esos centros, no en las corridas.
- Diario de tipo Prorrateo con destino CIF: **Debe** la cuenta débito del producto con el centro CIF / **Haber** la misma cuenta sin centro. El destino corridas sigue igual (Debe 1.2.03.01.001 con la etapa).
- El recálculo del costo del ERP y la anulación funcionan igual con destino CIF.

Migración **0046_prorrateo_cif.sql** (`prorrateos.destino`, `prorrateo_lineas.center_id`). Sin ella el prorrateo a corridas funciona igual y la opción CIF avisa que falta.

## 0.38.0 — sin publicar

Se quita la pestaña **Costos manuales (histórico)** de Costos y contabilidad (Freddy, 2026-12-10): los costos entran solo por el ERP (descargo de bodega, siembra).

- Se eliminan la pantalla `/costos/registros`, sus acciones (registrar, editar, anular, copiar recurrentes, agregar categoría o proveedor) y el formulario `CostForm`, que ya no usaba ninguna otra pantalla.
- No se borra ningún dato: los costos manuales antiguos siguen en el libro de costos, en los totales de cada centro y corrida, en el Historial de cada ciclo y en los diarios ya generados.

Sin migración nueva.

## 0.37.0 — sin publicar

Costos › Centros de costos queda solo con el reporte (Freddy, 2026-12-10).

- Se quita la sección **Camaroneras** de Costos: las camaroneras se crean y editan en el menú **Camaroneras**, y una piscina se cambia de camaronera al editarla en **Piscinas**.
- **Estructura del ERP** (importar el Excel y completar códigos) y **Niveles del árbol** pasan a **Ajustes**, debajo de «Estructura de centros de costo».

Sin migración nueva.

## 0.36.0 — sin publicar

El **Libro de costos** del mes muestra totales que se despliegan (Freddy, 2026-12-10).

- **Totales por elemento** (Alimento balanceado, Larva/postlarva…): cantidad por unidad, USD y % del total, ordenados de mayor a menor. Cada uno se abre con **«+»** para ver sus registros (fecha, centro, origen, documento) y se cierra con **«−»**. Empieza contraído.
- También **totales por camaronera u origen**, **Expandir/Contraer todo**, **búsqueda** por piscina, elemento o documento, y fila **Total del mes**.
- El libro ya no se corta en 100 registros: los totales suman todo el mes.

Sin migración nueva.

## 0.35.0 — sin publicar

Costos y contabilidad › Centros de costos ahora es un árbol que se abre y se cierra (Freddy, 2026-12-10).

- Se ven los **5 niveles**: empresa › camaronera › piscina › corrida › etapa (.10 a .90), con su código del ERP.
- Cada nivel con centros dentro lleva un **«+»** para expandir y un **«−»** para contraer. Empieza mostrando hasta las piscinas.
- **Ver hasta** Camaronera, Piscina, Corrida o Etapa (abre todo el árbol hasta ese nivel) y **Contraer todo**.
- **Buscar** por nombre o código (muestra el centro con sus niveles de arriba y de abajo) y **Solo con costo** para ocultar los centros en cero.
- Nueva columna **% del total** con una barra pequeña; en el celular se ven el nombre y el acumulado, con el monto del mes debajo.
- Se quitan los botones **Editar** de cada fila y **Nuevo centro**: piscinas, corridas, etapas y centros 901 a 905 se crean solos. Las camaroneras se siguen editando en su sección.

Sin migración nueva.

## 0.34.0 — sin publicar

Nuevo Inicio, ordenado como las plataformas de gestión camaronera (iQShrimp, JALA, XpertSea, Aquanetix): primero lo que hay que atender, luego los números y al final el detalle (Freddy, 2026-12-10).

- **Franja «Hoy» arriba:** cuántas piscinas están en «Atender ya» y «Revisar» (tocar lleva al control filtrado) junto a los registros que faltan de alimento, agua y muestreo.
- **Indicadores de la finca:** biomasa, FCR, supervivencia, **rendimiento (lb/ha)** nuevo, y alimento de 7 días.
- **Control de piscinas agrupado por camaronera**, con **talla** (camarones por libra) bajo el peso, **diferencia frente a la curva de referencia** y **cosecha estimada** (fecha en que llega al peso objetivo con su crecimiento semanal).
- La curva de crecimiento ya no ocupa medio Inicio: está en el panel de cada piscina, junto con talla, referencia y cosecha estimada.
- Ajustes › **Cosecha estimada**: peso objetivo de cosecha (por defecto 20 g).
- Se mantienen el semáforo y su «+», los filtros, el panel lateral, el modo explicativo, el Excel y el dinero solo para administración.

Migración **0045_peso_objetivo_cosecha.sql** (`companies.harvest_target_g`). Sin ella la app funciona igual y usa 20 g.

## 0.33.1 — sin publicar

- La anulación en el ERP graba en `saeuminv_an.uminv_usua_uminv` el `usuario_id` de `comercial.usuario` de quien anula (el usuario web, como el ERP), no `usua_cod_usua`: con ese número el ERP mostraba el nombre de otra persona. Agente 1.9.1.

Sin migración nueva.

## 0.33.0 — sin publicar

Anular un descargo que ya está en el ERP lo hace igual que la anulación del propio ERP (Freddy, 2026-12-10, `eliminar_movimiento`).

- No se anula si el egreso tiene asiento contable en el ERP (`minv_comp_cont` con valor distinto de 0), además de no anularse si ya está contabilizado (estado distinto de 1).
- Antes de poner en cero, copia la cabecera y las líneas tal como están a `saeminv_an` y `saedmov_an`. Se copian por nombre las columnas que tienen las dos tablas, porque en el ERP `saeminv` tiene columnas que `saeminv_an` no tiene.
- Pone en cero los mismos campos que el ERP: en `saedmov` cantidades, costos, precios, descuentos, impuestos, IVA, ICE, estado 0 y lote vacío; en `saeminv` estado 0, total, con y sin IVA, IVA, otros, flete, impuestos y descuento.
- Registra la anulación en `saeuminv_an` (empresa, sucursal, ejercicio, comprobante, usuario del ERP de quien anula, fecha, estado AN; id `uminv_cod_uminv` = mayor + 1 si la columna no lo pone sola).
- Sigue devolviendo el stock a `saeprbo` y poniendo el kardex en 0 (desde 0.32.0), todo en la misma transacción.
- Agente 1.9.0. Permisos nuevos en el ERP: ver `agente/README.md`.

Sin migración nueva.

## 0.32.0 — sin publicar

El egreso de la app en el ERP se graba igual que el consumo del propio ERP (Freddy revisó el checklist el 2026-12-09).

- No graba si el ejercicio del ERP no está abierto (`saeejer.ejer_est_ejer` distinto de A) o el periodo del mes está cerrado (`saeprdo.prdo_est_prdo` = C). El descargo queda por enviar con el motivo.
- Descuenta el stock en `saeprbo` y graba el kardex en `saecost` (tipo E) por línea, en la misma transacción. Al anular, devuelve el stock y pone ese kardex en estado 0. Los egresos enviados antes de esta versión no descontaron stock y al anularlos no se toca.
- `dmov_sald_ant` y `dmov_nuev_sal` en dinero (saldo × costo); tipo de cambio = el último de `saetcam`; secuencial y forma de `saedefi` por empresa, sucursal, módulo 10 y tipo 1; descuentos, IVA, ICE e impuestos de la línea en 0; hora de creación con fecha; `minv_fec_entr`, `minv_fec_regc` y `minv_fec_valo`; mes sin cero adelante; detalle por línea (documento y centro de costo).
- Agente 1.8.0. Permisos nuevos en el ERP: `UPDATE (prbo_dis_prod)` en `saeprbo`, `INSERT` en `saecost`, `UPDATE (cost_est_cost)` en `saecost` y `SELECT` en `saeprdo`, `saetcam` y `saecost`.

Sin migración nueva.

## 0.31.0 — sin publicar

El costo de los descargos y siembras lo manda el ERP (Freddy). El proceso de costo promedio del ERP reescribe `dmov_cun_dmov` y `dmov_cost_pro` en `saedmov` (y `minv_tot_minv`) cuando hay una devolución, una modificación o una anulación, solo en los egresos en estado 1 (pendientes de contabilizar); ahora la app trae ese costo.

- Agente 1.7: `/v1/costos-movimientos` lee en solo lectura el costo actual (`dmov_cun_dmov`; total = cantidad × costo) y el estado de los egresos que grabó la app, buscados por comprobante y referencia. Un egreso ya contabilizado en el ERP se revisa una última vez y deja de releerse. No necesita permisos nuevos en el ERP.
- La app relee el costo al abrir Bodega › En el ERP o Diarios contables (como máximo cada 30 minutos) y con el botón «Revisar costos del ERP». Si cambió, recalcula: costo y subtotal de la línea, total del descargo, alimento o insumo cargado a la etapa de la corrida, kardex de la app, prorrateo vigente de la línea (reparto con los mismos pesos, costos por corrida y su diario) y diario del descargo; en la siembra, el costo de la larva (etapa 20) y su diario.
- Cada cambio queda registrado con el costo anterior y el nuevo, la fecha y el movimiento (Bodega › En el ERP › Costo del ERP, y en el historial del descargo).
- No se recalcula si el mes está cerrado, si el diario del movimiento o del prorrateo ya se exportó, si la corrida ya se cerró o si el movimiento ya no está «Grabado»: queda como alerta en Bodega › En el ERP y en Diarios contables. También avisa si el egreso está anulado o no aparece en el ERP.

Migración: `0044_costo_erp_recalculado.sql`. Hay que actualizar el agente a la 1.7.

## 0.30.1 — sin publicar

Corrección (Freddy, primer envío real).

- Un descargo integrado al inventario del ERP sigue «Grabado»: el registro es directo en la app y en el ERP, así que ya no pasa a «Contabilizado». Que está en el ERP, con su número de egreso, se ve en el detalle para administración y en Bodega › En el ERP. Los que habían pasado a «Contabilizado» vuelven a «Grabado» (migración 0043). Anular uno de ellos lo anula primero en el ERP.
- Agente 1.6.2: «número repetido» al grabar. La secuencia del ERP para `minv_num_comp` está atrás del máximo de `saeminv`, así que el agente ahora usa el máximo + 1, bajo bloqueo y con dos reintentos si otro egreso toma ese número en el mismo instante. `dmov_cod_dmov` lleva el número de línea (1, 2, 3…), como estaba en el pedido. Los errores del ERP ahora muestran la restricción y el detalle.
- Agente 1.6.1: al grabar un egreso en el ERP salía «permiso denegado a la tabla saeprbo». El agente bloqueaba las filas de stock (`SELECT … FOR UPDATE`), y eso pide permiso de UPDATE sobre `saeprbo`. Ahora solo las lee, que es el permiso que tiene el usuario del ERP. Hay que actualizar el agente.

Migración: `0043_descargo_erp_grabado.sql`.

## 0.30.0 — sin publicar

Salidas de bodega al ERP como egreso de inventario (Freddy). Empieza en vista previa: no escribe en el ERP hasta activarlo.

- Cada descargo (alimento e insumos, con o sin centro de costo) y cada siembra con larva del ERP se graban en el ERP en el momento de grabarlos, uno por uno, como egreso (transacción C001, configurable): cabecera en `saeminv` y una línea por producto en `saedmov`, con estado 1 (pendiente de contabilizar en el ERP). Los productos con Prorratea van sin centro de costo.
- En el ERP se toma el secuencial de `saedefi` + 1 (con bloqueo, y se guarda allí después de usarlo), el usuario por la cédula (`comercial.usuario`), el ejercicio del año y, al momento de enviar, el stock, el costo promedio y la unidad de `saeprbo`. Si no alcanza el stock o falta el centro de costo en el ERP, no se graba nada y queda el motivo.
- No se graba dos veces el mismo descargo: la referencia de la app (ACUIMACHALA DA-000012) va en el egreso.
- Grabado en el ERP, el descargo pasa a «Contabilizado» con el número del egreso. Si se anula en la app, la anulación se replica primero en el ERP (estado 0, cantidades y costos en cero), solo mientras el ERP no lo haya contabilizado; si ya está contabilizado allá, no se anula. En una siembra ya grabada no se cambia la larva ni se anula la corrida.
- La parte contable sigue igual: los diarios por tipo de movimiento se integran al ERP a fin de mes, por lote.
- Bodega › En el ERP (administración): bitácora de descargos y siembras con su número en el ERP, vista previa, Enviar pendientes y Reintentar.
- Ajustes › Descargos en el ERP: Apagado, Vista previa o Activo, y el código de la transacción.
- Detalle del descargo (administración): estado del envío, «Ver qué se grabaría» (costo del ERP frente al de la app, saldos antes y después) y Enviar o Reintentar.
- Agente 1.6.0: rutas nuevas `POST /v1/movimiento-inventario` y `POST /v1/anular-movimiento`. Hay que actualizar el agente (`agente/actualizar.ps1`) y dar al usuario del ERP de la conexión los permisos que lista `agente/README.md` (`INSERT` en `saeminv` y `saedmov`, `UPDATE` del secuencial en `saedefi` y de estado, cantidades y costos para anular).

Migración: `0042_descargos_erp.sql`.

## 0.29.1 — sin publicar

Corrección (Freddy).

- Bodega › Descargos: al hacer clic en cualquier fila se abría siempre el DA-000001. El área clicable de cada fila cubría toda la tabla y ganaba la última fila. Ahora cada fila abre su propio descargo. Lo mismo se corrige en Corridas, Camaroneras, Transferencias y demás listas con filas clicables.

Sin migración nueva.

## 0.29.0 — sin publicar

Diarios previos para el ERP por tipo de movimiento (Freddy).

- Costos › Diarios ya no junta todo el mes en un solo diario: arma uno por tipo de movimiento (Descargo de bodega, Siembra, Prorrateo y, cuando haya, Transferencia de juveniles y Cosecha), con fecha del último día del mes. Cada uno suma sus movimientos por cuenta y centro de costo y debe cuadrar por sí solo.
- Cada línea conserva su centro de costo, también en el haber (antes el haber se juntaba sin centro; afectaba a las transferencias).
- Cada diario tiene su estado, su «Descargar Excel» y su «Marcar como exportado»: se puede exportar un tipo aunque otro esté incompleto. «Descargar todos en Excel» trae una hoja por tipo y el detalle.
- «Movimientos del mes» queda ordenado por tipo.

Sin migración nueva.

## 0.28.1 — sin publicar

Cambio más rápido entre opciones del menú (Freddy).

- Cada pantalla ya no consulta a Supabase Auth para saber quién tiene la sesión: valida el token con la clave pública del proyecto (getClaims), igual que el middleware. Un viaje menos a Supabase por pantalla.
- Piscinas lee piscinas, camaroneras y su relación a la vez (antes en dos tandas).
- Volver a una opción del menú visitada hace menos de 30 s es instantáneo (memoria del navegador de Next). Grabar algo la vacía.

Sin migración nueva.

## 0.28.0 — sin publicar

Centros de costo de la app en el ERP (Freddy).

- La estructura nueva (camaronera 1.NN., piscina o pre-criadero 1.NN.PPP., corrida 1.NN.PPP.AAMM. y etapas .10 a .90, más los indirectos 901–905) se crea sola en la tabla `saeccosn` del ERP al crear una camaronera, una piscina o un pre-criadero y al iniciar una corrida. Los centros que el ERP ya tenía (1.01., 1.02.…) quedan como histórico.
- Como las filas del ERP: agrupadores con punto final y sin movimiento; etapa (nivel 5) sin punto y con movimiento; padre, nivel, orden correlativo, estado N, sucursal de Bodega › Ajustes, fecha de inicio en corrida y etapas, y la cédula de quien lo creó como usuario.
- Solo INSERT de lo que falta, en una transacción y con consultas fijas: nunca modifica ni borra nada del ERP. Si un código ya existe con otro nombre, avisa y no lo toca.
- Nueva pestaña Costos › Centros en el ERP: modo (vista previa, activo o apagado), «Ver vista previa» (lee el ERP sin escribir y muestra cada fila tal como se crearía), «Enviar pendientes» y bitácora con estado, motivo, intentos y orden en el ERP. Empieza en vista previa: no escribe en el ERP hasta pasarlo a Activo.
- Agente 1.5.0: ruta `/v1/centros-costo` y archivo nuevo `centros-costo.mjs`. Actualízalo con `agente/actualizar.ps1`.

Migración: `0041_centros_costo_erp.sql` (después de 0040).

## 0.27.0 — sin publicar

Confirmar el correo lleva al ingreso (Freddy).

- El enlace de confirmación del correo acepta la invitación (perfil Campo) y lleva a Ingresar con el correo ya escrito: la persona solo pone su contraseña. Si el enlace ya se usó o venció, lo dice.
- Se elimina el formulario «Registra tu camaronera» (/empresa/nueva). Una cuenta sin camaronera ve «Tu cuenta aún no tiene acceso» y puede salir.
- El usuario del ERP de quien tiene la sesión se ve siempre: en el menú lateral (con su nombre) y en la cabecera del celular.

Sin migración nueva.

## 0.26.2 — sin publicar

- Crear cuenta: la tabla de usuarios del ERP está en el esquema `comercial` (Freddy). La consulta ahora lee `comercial.usuario`. Agente 1.4.1: actualízalo con `agente/actualizar.ps1`.

Sin migración nueva.

## 0.26.1 — sin publicar

- Corrige la pantalla de ingreso: sin sesión, /login mandaba siempre a la raíz y perdía sus parámetros, así que la pestaña «Crear cuenta» no cambiaba y no se veían los mensajes de error o de éxito del registro. Viene de 0.25.1.

Sin migración nueva.

## 0.26.0 — sin publicar

Crear cuenta con la cédula validada en el ERP Jireh (Freddy).

- «Crear cuenta» pide cédula (10 dígitos, cédula ecuatoriana con dígito verificador), correo y contraseña.
- La app busca la cédula en la tabla `usuario` del ERP (`usuario_user`, `usuario_nombre`, `usuario_apellido` donde `empl_cod_empl` = cédula), con la conexión ERP de Bodega › Ajustes. La cédula viaja como parámetro, nunca dentro del SQL. Si no aparece: «Usuario no encontrado. Regístralo en el ERP Jireh».
- Los datos quedan como invitación con perfil Campo; al confirmar el correo e ingresar, la persona aparece en Equipo › Personas con acceso con nombre, cédula y usuario del ERP. Una cédula no puede tener dos cuentas.
- Equipo › «Crear cuenta con cédula»: el administrador lo activa para su empresa (una sola empresa recibe las cuentas nuevas).
- Agente 1.4.0: nueva ruta `/v1/usuario` con la consulta fija. Si la conexión ERP va por agente, actualízalo con `agente/actualizar.ps1`.

Migración: `0040_registro_cedula_erp.sql`.

## 0.25.1 — sin publicar

El ingreso es la pantalla principal (Freddy).

- Quien abre la dirección del sitio sin sesión ve directamente la pantalla de Ingresar / Crear cuenta (antes veía la presentación).
- Quien ya tiene sesión entra a Inicio; si abre /login también va a Inicio.
- La presentación pública sigue disponible en /bienvenida (mapa del sitio actualizado).

Sin migración nueva.

## 0.25.0 — sin publicar

Se quita el prorrateo mensual por reglas (Freddy). El único prorrateo es el de los descargos sin centro de costo, que no cambia.

- Costos › Prorrateo muestra solo «Descargos por prorratear» y «Prorrateos de descargos». Ya no están «Prorrateo del mes», «Correr prorrateo», las reglas (901 a 905) ni su historial.
- La migración borra las reglas, las corridas del prorrateo y sus movimientos de costo, sin dejar histórico, y las funciones que los usaban. Los centros indirectos 901 a 905 siguen, pero ya no crean reglas.
- El costo indirecto de cada corrida (ficha e indicadores) ahora es lo que recibió del prorrateo de descargos.
- «Por repartir» (Costos) muestra solo los descargos sin centro de costo por prorratear.

Migración: `0039_quitar_prorrateo_por_reglas.sql`.

## 0.24.3 — sin publicar

Regla contable del diario de prorrateo (Freddy).

- En el descargo sin centro de costo, la cuenta débito del producto es transitoria (por ejemplo 5.1.01.04.022 Suministros materiales y repuestos). En el diario de Prorrateo esa misma cuenta va al **haber** sin centro, y la contrapartida en el **debe** es 1.2.03.01.001 Animales vivos en crecimiento con el centro de la etapa de cada piscina.
- La contrapartida se puede cambiar en Cuentas contables › Prorrateo de descargos.
- Los diarios de prorrateo que aún no se exportaron se rearman con la regla al correr la migración.

Migración: `0038_prorrateo_contrapartida.sql`.

## 0.24.2 — sin publicar

Rendimiento medido con Lighthouse (móvil simulado) en Bienvenida e Ingreso.

- Logo del camarón: de 92 KB a 11 KB (tamaño 2x del mayor uso y paleta optimizada, sin cambio visible). Se carga en todas las pantallas, incluido el menú; las páginas pesan cerca de 25 % menos (310 → 236 KiB).
- Título y descripción de la página siempre en la cabecera del HTML (antes Next los mandaba al final): SEO de Bienvenida 92 → 100.
- «machala» del logo sobre azul marino con coral un poco más claro: contraste 4,6:1 (AA). Accesibilidad de Bienvenida 96 → 100.

Resultado: Rendimiento 97–100, Accesibilidad 100, Buenas prácticas 100 y SEO 100 en ambas páginas.

Sin migración nueva.

## 0.24.1 — sin publicar

Pulido visual y de uso (guía UI/UX Pro Max, la misma con la que se armó el sistema de diseño).

- Al cambiar de pantalla aparece un esqueleto con la forma de la página (título, tiles y tabla) en vez del texto «Cargando…».
- Avisos de guardado y error con ícono (visto o alerta) en vez del carácter ✓; el paso terminado del ciclo, la columna Prorratea y el botón de quitar línea del descargo usan íconos SVG.
- Los botones responden al toque (se hunden un poco); se desactiva con «reducir movimiento».
- En las tablas de datos la cabecera queda fija al desplazar; las tablas de Transferir usan el mismo estilo que el resto.

Sin migración nueva.

## 0.24.0 — sin publicar

Prorrateo de los descargos sin centro de costo.

- Costos › Prorrateo: nuevo bloque «Descargos por prorratear» con las líneas de descargo sin piscina (productos con Prorratea, por ejemplo el diésel). Se eligen los descargos y los parámetros: fecha, camaronera (o todas), base (hectáreas, hectáreas-día, días de corrida, kg de alimento, muestreos o partes iguales), etapa que recibe (30 Engorde o 10 Preparación), piscinas que reciben y concepto. «Ver reparto» muestra cuánto le toca a cada piscina; «Prorratear» lo aplica.
- Al prorratear, el costo entra a la etapa de cada corrida (al centavo; la última lleva la diferencia) y se arma un diario de tipo **Prorrateo** (PRO-000001): Debe la cuenta débito del producto con el centro de costo de cada etapa / Haber la misma cuenta sin centro. El concepto dice la base, la camaronera, cuántas corridas y el concepto escrito.
- Un prorrateo se puede anular (mes abierto y diario sin exportar): los descargos vuelven a quedar por prorratear. Un descargo ya prorrateado no se anula hasta anular su prorrateo.
- «Por repartir» (Costos) suma lo que falta prorratear de estos descargos.

Migración: `0037_prorrateo_descargos.sql`.

## 0.23.1 — sin publicar

- Cuentas contables: si falta ejecutar la migración 0036, la pantalla lo avisa en vez de ocultar la columna Prorratea sin decir nada.

Sin migración nueva.

## 0.23.0 — sin publicar

Casilla «Prorratea» por producto.

- Cuentas contables › Productos: nueva columna y casilla **Prorratea**, editable en «Editar» y «Agregar producto». También va en el Excel (columna opcional `prorratea`: si, no o vacío; vacío deja lo que tenía).
- Descargo de bodega: un producto con Prorratea se puede registrar sin piscina («Sin centro de costo (prorratea)»; al agregarlo empieza así). Sale de la bodega y va al diario sin centro de costo (Debe cuenta débito del producto / Haber cuenta crédito); no se carga a ninguna corrida. Los demás productos siguen exigiendo la piscina.

Migración: `0036_prorratea_producto.sql`.

## 0.22.0 — sin publicar

Pre-criaderos y transferencias de juveniles a las piscinas.

- Al agregar una piscina se elige el tipo: Piscina de engorde (001 a 499) o Pre-criadero (01 a 99, código 501 a 599, «CAM 12. PRE-CRIADERO 01»). Tienen las mismas corridas y etapas; en el pre-criadero son 30 Levante / pre-engorde, 40 Transferencia (salida) y 50 Cierre de lote. En las piscinas, la etapa 20 pasa a «Siembra / recepción».
- Nueva opción «Transferir» en el bloque Piscinas (solo administración): uno o varios pre-criaderos pasan sus juveniles a una o varias piscinas de la misma camaronera (1 a 1, 1 a N y N a 1), en un documento TRB. El costo se reparte entre los destinos por juveniles o por libras, al centavo (el último destino lleva la diferencia).
- Cada transferencia es Parcial o Vaciado final (obligatorio). Parcial: se lleva saldo × juveniles transferidos ÷ juveniles disponibles (sembrados menos los ya transferidos) y el pre-criadero sigue abierto, recibiendo balanceado e indirectos. Vaciado final: se lleva el 100 % del saldo que quede aunque salgan menos juveniles (la mortalidad queda en el costo del juvenil), y el pre-criadero queda en 0 y cerrado.
- El costo sale por la etapa 40 del pre-criadero y entra a la etapa 20 de la piscina; no se tocan los costos históricos. El pre-criadero queda en 0 y su corrida cerrada: ya no recibe costos. Los indirectos que llegan después por los días anteriores a la transferencia pasan solos a las piscinas.
- La corrida del pre-criadero se llama «CAM 12. PRE-CRIADERO 01. LOTE/CORRIDA 12-2026».
- La piscina queda sembrada con los juveniles y el peso que llegan; los días de cultivo cuentan desde la siembra de la larva en el pre-criadero, y la ficha muestra desde cuándo está en la piscina y de qué pre-criadero vino (con enlace).
- Diario de cada transferencia: Debe 1.2.03.01.002 Recepción de juveniles (centro de la etapa 20 de la piscina) / Haber 1.2.03.01.003 Liquidación y transferencia biológica (centro de la etapa 40 del pre-criadero). Son cuentas sugeridas: se cambian en Cuentas contables › Transferencias de juveniles.
- Anular una transferencia: solo si ninguna piscina se cosechó ni cerró, el diario no se exportó y no hay otra transferencia posterior del mismo pre-criadero.
- Descargo: los insumos de la maniobra (hielo, oxígeno…) pueden ir a la etapa 20 de la piscina que recibió juveniles.
- Prorrateo: nueva base «Días de corrida»; un pre-criadero transferido cuenta solo los días antes de la transferencia.
- Indicadores: el costo de la corrida suma los juveniles recibidos y resta lo transferido, así la camaronera no cuenta dos veces.

- Al crear una camaronera se crean solos sus centros indirectos (CIF / prorrateo) con tres niveles: 1.NN.901 Administración, 902 Mantenimiento, 903 Bombeo y canales, 904 Laboratorio y calidad y 905 Seguridad y servicios, cada uno con .0001 y .0001.01 («CAM 12. ADMINISTRACION»). El costo se carga en .0001.01. Las camaroneras que ya existen reciben la misma estructura y lo que estaba en 1.NN.9xx (costos y reglas de prorrateo) pasa a 1.NN.9xx.0001.01.

Migraciones: `0034_precriaderos_transferencias.sql` y `0035_indirectos_camaronera.sql`.

## 0.21.0 — sin publicar

Ejemplos con datos reales en el «+» de cada indicador.

- Si la piscina tiene los datos, el «+» muestra «Con tus datos» y hace la cuenta con sus números (por ejemplo, Biomasa: 412.000 camarones × 11,8 g = 4.861.600 g ÷ 453,6 = 10.718 lb), con el mismo resultado que el indicador.
- Aplica a biomasa, peso, crecimiento, supervivencia, población, densidad, FCR, alimento, alimento 7 días, cosechado, rendimiento, agua y dinero, en la ficha de la piscina y en el panel de Inicio.
- En los totales de la finca (Inicio): biomasa (suma de piscinas), FCR, supervivencia y alimento de 7 días.
- Sin datos suficientes se sigue mostrando el ejemplo fijo.

Sin migración.

## 0.20.0 — sin publicar

Camaroneras al inicio del bloque Piscinas (solo administración): Camaroneras, Piscinas, Corridas, Sembrar, Cosechar, Historial.

- Pantalla Camaroneras: lista con número, piscinas, hectáreas y piscinas en cultivo. Sin camaroneras, la pantalla es directamente el formulario para crear la primera.
- Nueva camaronera: número de 2 dígitos y nombre (si se deja vacío, «Camaronera 80»). Muestra el código 1.80 antes de grabar y avisa si el número ya existe.
- Desde cada camaronera, «Agregar piscina» abre el formulario de Piscinas con esa camaronera elegida. Editar cambia nombre y número (el número no cambia si ya hay costos).
- Piscinas sin camaroneras lleva a crear la camaronera primero.
- Usa la misma acción que Costos › Estructura (sin duplicar reglas).

Sin migración (usa la 0033).

## 0.19.0 — sin publicar

Corridas en el menú de Piscinas, en el orden del ciclo: Piscinas, Corridas, Sembrar, Cosechar, Historial.

- Pantalla Corridas: corridas abiertas (o cerradas del último año) por camaronera, con piscina, «Corrida dd-mm-aaaa», etapa en curso (Preparación, Engorde, Cosecha) y días. Desde cada fila: Sembrar si está en preparación, Registrar si ya está sembrada.
- Nueva corrida: camaronera → piscinas libres (se pueden marcar varias o todas) → fecha de inicio. Antes de grabar muestra el nombre de cada corrida («CAM 80. PISCINA 02. CORRIDA 07-12-2026») y avisa si una piscina ya tuvo corrida ese mes. Si una no se puede, no se crea ninguna.
- «Iniciar corrida» de Piscinas y de la ficha de la corrida abre este mismo formulario con la piscina marcada.
- La explicación de qué es una corrida va detrás del «+» junto al título.

Sin migración (usa la 0033).

## 0.18.0 — sin publicar

La estructura Empresa › Camaronera › Piscina › Corrida › Etapa se ve en las pantallas, con nombres.

- Ficha de la corrida: arriba, la ruta completa (por ejemplo ACUIMACHALA › Camaronera 63 › P01 › Corrida 07-12-2026 › Preparación), en lugar de «Piscinas / P01». La etapa es la que está en curso: Preparación, Engorde, Cosecha o Cierre de corrida.
- Registrar: la piscina elegida muestra la misma ruta.
- Piscinas: muestra la empresa y, si se filtra, la camaronera.
- Siembra y descargo de bodega: la corrida se nombra por su fecha de inicio («Corrida 07-12-2026»); la siembra muestra la ubicación desde la empresa.
- Los códigos (1.63.001.2612…) quedan solo para administración: en la ficha, en Dinero o en Detalles para administración.

Sin migración (usa la 0033).

## 0.17.0 — sin publicar

Centros de costo con codificación automática (reglas de Freddy).

- Empresa: siempre 1, cada empresa con su árbol; se ve en Ajustes › Estructura de centros de costo, con lo que esté por revisar.
- Camaronera: número de 2 dígitos que se escribe al crearla (1.80), sin repetirse en la empresa.
- Piscina: número de 3 dígitos (1.80.002), del nombre o escrito en el formulario; no se repite en la camaronera y no cambia si ya tiene costos.
- Corrida: empieza con «Iniciar corrida» (preparación) y su fecha de inicio da el código AAMM (1.80.002.2612, «CAM 80. PISCINA 02. CORRIDA 07-12-2026»). La fecha no se cambia; no hay dos corridas en el mismo mes. Se crean solas sus etapas .10 a .90. La siembra se registra después en esa corrida.
- Una corrida sin costos ni registros se puede anular desde su ficha: se borran sus códigos.
- Cargos: larva solo en .20 Siembra; alimento solo en .30 Engorde (y solo en piscinas sembradas); insumos del descargo en .10 Preparación (sin sembrar) o .10/.30 (sembrada); .50 y .90 solo el administrador.
- Recodifica lo que ya existe: camaroneras de 1 dígito a 2, número de cada piscina, corridas con el AAMM de su inicio (= fecha de siembra), nombres nuevos, costos en la etapa que corresponde y diarios no exportados.

Migración: `0033_codificacion_centros_costo.sql`.

## 0.16.0 — sin publicar

Detalle del descargo de bodega más limpio.

- El usuario solo ve el descargo y la opción de anular (con un texto más corto).
- Estado (quién grabó, qué generó), «Contabilizar en el ERP» y la auditoría pasan a «Detalles para administración», plegado al final y visible solo para administradores.

Sin migración.

## 0.15.1 — sin publicar

Inicio más limpio: el semáforo y el control de piscinas quedan en un solo bloque.

- Se quita el bloque «Semáforo de piscinas»; su información pasa a «Control de piscinas», que sigue ordenado con las piscinas en rojo y amarillo primero y con los filtros por estado.
- Junto al estado de cada piscina en rojo o amarillo hay un «+»: abre el motivo, qué hacer y el botón para registrar (alimento, agua o muestreo). Se ve aunque el modo explicativo esté apagado.
- Se quita el texto fijo al pie de la tabla; la explicación de los colores está en el «+» del título.
- Se actualiza la caché de la app instalada para que tome el nuevo estilo.

Sin migración.

## 0.15.0 — sin publicar

Muestreos más prácticos: se elige qué se registra y cómo se escribe el peso.

- «¿Qué vas a registrar?»: Grameo (peso), Población con atarraya, o Grameo y población. Solo se muestran las casillas de lo elegido, en «Una piscina» y en «Varias piscinas».
- Grameo con «Forma de entrada»: «Peso total y cantidad de animales» (la app calcula el peso promedio) o «Peso promedio» directo.
- La app recuerda la última elección en el teléfono.
- Un muestreo solo de población ya no pide peso. El peso, el crecimiento y el pendiente semanal de grameo salen del último muestreo con peso.
- Al corregir un muestreo se abre con lo que se registró; si se cambia la elección, lo que queda oculto se borra.

Migración: `0032_muestreo_poblacion_sola.sql` (el peso promedio deja de ser obligatorio). Sin ella, el grameo funciona igual que antes y solo falla el guardado de población sin peso, con un aviso claro. Va después de la 0031 (laboratorio de agua, 0.14.0).

## 0.14.0 — sin publicar

- Ajustes › Registro de agua: casilla para mostrar u ocultar la sección «Laboratorio (opcional)» (amonio total, nitrito, alcalinidad) del registro de agua. Queda oculta por defecto; los datos ya anotados se conservan y se ven en el historial.

Migración: `0031_laboratorio_agua.sql`.

## 0.13.2 — sin publicar

- Corrección: un error del servidor al grabar un descargo ya no se toma como «sin señal». Con Internet se muestra el motivo y el descargo sigue en el formulario para volver a intentar.
- La cola de descargos del teléfono deja de reintentar a ciegas: si el servidor responde con error, muestra el motivo con «Reintentar», «Abrir para corregir» o «Descartar».

Sin migraciones.

## 0.13.1 — sin publicar

- Descargo con «Camaronera: Todas»: en «Varias piscinas» se marcan todas las piscinas de todas las camaroneras con un clic.
- Las piscinas salen ordenadas por camaronera y luego por piscina (P2 antes que P10), en «Varias piscinas» y en el selector de cada línea.

Sin migraciones.

## 0.13.0 — sin publicar

Alimento para varias piscinas en un paso y la camaronera siempre visible.

- Descargo › «Varias piscinas»: buscas el producto, marcas las piscinas (agrupadas por camaronera, con «todas») y pones la cantidad por piscina, la misma para todas o repartiendo un total en partes iguales o según hectáreas. Los kg salen de la unidad del ERP («SACO 25 KG»). Crea una línea por piscina, que se revisa y corrige como cualquier otra.
- «Repetir el último descargo»: copia piscinas, productos y cantidades del último descargo grabado de la camaronera, con el costo de hoy. No copia corridas cerradas ni productos sin stock en la bodega.
- La camaronera se ve junto a cada piscina: selector («P01 · Camaronera»), líneas del descargo, impresión, Historial y Registrar. Aviso antes de grabar si un descargo mezcla camaroneras.

Sin migraciones.

## 0.12.1 — sin publicar

La app responde más rápido; no cambia la forma de usarla.

- Inicio y el Excel de ciclos leen los ciclos abiertos en pocas consultas por lotes, no siete por piscina.
- Una sola validación de usuario y empresa por página; el middleware valida el token sin ir a Auth.
- Pantalla de carga al navegar.

Migraciones: `0025_rendimiento` (índices y costo indirecto por lote). Ya está en la lista de Ajustes › Versión y base de datos como pendiente.

## 0.12.0 — sin publicar

Cada cosecha genera su diario contable cuadrado.

- Débito: inventario de camarón cosechado (cuenta débito del producto camarón del ERP, movimiento Cosecha). Crédito: 1.2.03.01.001 Animales vivos (cuenta crédito del mismo producto). Valor: costo acumulado de la corrida.
- El costo se reparte entre las cosechas de la corrida según las libras. Los raleos se valoran cuando llega la cosecha final (o se cierra la corrida); antes quedan «incompletos».
- El producto camarón se elige en Ajustes › Descargo de bodega. Cosecha anulada: su diario queda anulado.
- Asiento provisional, a ajustar con las directrices técnicas de cosecha.

Migraciones: `0030_diario_cosecha`.

## 0.11.0 — sin publicar

El descargo de bodega sirve para cualquier producto del ERP y funciona sin señal.

- Cada línea es **alimento** (crea el registro de alimento de la piscina, como antes) o **insumo** (cal, probiótico, melaza, combustible…): el insumo no pide kg y carga su costo a la etapa de la corrida. La app lo decide por la línea, grupo, categoría o nombre del producto en el ERP (balanceado o alimento = alimento).
- Sin señal: se busca en el último stock leído en el teléfono y, al grabar, el descargo queda en el teléfono. Cuando vuelve la señal se envía solo; el servidor lee el saldo del ERP en ese momento y lo graba solo si alcanza. Si no alcanza, queda como borrador con el motivo.
- Un descargo reenviado nunca se graba dos veces.
- El descargo nuevo se puede abrir sin señal (se guarda en el teléfono como Registrar).

Migraciones: `0029_descargo_insumos_sin_senal`.

## 0.10.0 — sin publicar

Todo lo que mueve dinero o inventario entra por el ERP y genera su diario cuadrado.

- El alimento se registra solo con un descargo de bodega (productos, stock y costo del ERP). Registrar › Alimento lleva al descargo.
- Ya no se registran costos a mano ni movimientos manuales del libro. Los anteriores quedan en «Costos manuales (histórico)»: se pueden anular, no editar.
- El costo de la larva sale solo de la siembra con larva del ERP; «Corregir siembra» ya no lo cambia.
- Agua y muestreos siguen registrándose a mano (son mediciones).

Migraciones: `0028_sin_registros_manuales`.

## 0.9.0 — 2026-12-06

Primera versión numerada, antes de entrar a producción.

- Menú en tres bloques: Hoy, Piscinas y Administración. Costos, cuentas contables y diarios juntos en Administración, fuera del trabajo diario.
- Pasos del ciclo de cada piscina (preparar, sembrar, engorde, cosechar y cerrar) con «Qué sigue».
- Semáforo de piscinas arriba en Inicio, con motivo, qué hacer y datos clave.
- Botón «+» que explica cada indicador y modo explicativo en Ajustes para mostrar u ocultar las ayudas.
- Navegación en el celular: botón Guardar fijo, menús que no se salen de la pantalla, descargo de bodega compacto.
- Versión visible en el menú y en Ajustes, que además avisa las migraciones pendientes.

Migraciones: `0026_modo_explicativo`, `0027_registro_migraciones`.
