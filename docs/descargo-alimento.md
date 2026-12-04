# Descargo de alimento (bodega)

Registro del alimento que sale de la bodega, con el stock leído del ERP. Menú **Registrar › Descargo de bodega** (`/bodega`).

## Puesta en marcha (una vez)

1. Ejecutar en el editor SQL de Supabase `supabase/migrations/0018_descargo_alimento.sql`, `0019_productos_del_erp.sql` y `0020_etapa_por_linea.sql`.
2. Actualizar el agente de la red interna a la **versión 1.3** (carpeta `agente/`): en PowerShell como administrador, ejecuta `agente\actualizar.ps1`, que respalda, copia `agente.mjs` y `package.json` a `C:\acuimachala-agente` y reinicia la tarea programada `AcuimachalaAgente`. Con una versión anterior, la app pide actualizarlo.
3. **Ajustes › Descargo de bodega** (administración):
   - Conexión del ERP (la de *Ajustes › Conexiones*), empresa (`prbo_cod_empr`) y sucursal (`prbo_cod_sucu`).
   - Tope por descargo para el personal de campo (opcional).
   - Bodegas: código del ERP (`prbo_cod_bode`), nombre y camaronera.
Los **productos no se crean ni se editan en la app**: código, nombre, código de barras, unidad, stock disponible y costo promedio salen del ERP; la app solo los lee y los asigna a las líneas.

## Cómo funciona

- **Productos, stock y costo**: la app pregunta al ERP con la consulta de la empresa, tal cual, fija y de solo lectura: `saeprbo` con `saeprod`, unidad de `saeunid`, código de barras, líneas, grupos, categorías y marcas; solo productos activos (`prbo_est_prod = '1'`) y con saldo distinto de 0. Solo viajan empresa, sucursal y bodega; el agente no acepta SQL.
- **Cantidad**: en la unidad del ERP, sin convertir. Si la unidad es kilogramos, los kg del registro de alimento son la cantidad; con otra unidad (saco, quintal…) los kg se escriben en la línea.
- **Disponible** = `prbo_dis_prod` del ERP, tal cual, en otro color para distinguirlo. Un descargo grabado en la app no se resta hasta que se registre en el ERP.
- **Costo** = costo promedio actual del ERP (`prbo_uco_prod`), con sus decimales; se vuelve a leer al grabar. Solo si el ERP no lo da se escribe a mano.
- **Grabar** (una sola transacción en la base): revisa obligatorios, mes abierto en Costos, tope y stock (leído del ERP en ese momento); crea un registro de alimento **ALI** por línea en su piscina (con el documento `DA-000001` en «Egreso de bodega») y el costo cae en el centro de costo elegido en la línea.
- **Contabilizar** (administración): cuando el egreso ya está en el ERP, se anota su número.
- **Anular** con motivo: un borrador lo anula quien lo creó o la administración; uno grabado, solo la administración, y anula sus registros de alimento y saca el costo. Un contabilizado se corrige en el ERP.
- El alimento que viene de un descargo no se edita suelto en el historial: se corrige anulando el descargo.
- **Auditoría**: crear, editar, grabar (con el stock del ERP usado), contabilizar y anular quedan en `record_history`; la administración la ve al pie de cada descargo.

- **Camaronera y centro de costo**: se sigue la estructura de Costos: empresa (1) › camaronera (1.12) › piscina (1.12.001) › corrida (1.12.001.2601) › etapa (1.12.001.2601.30). Al elegir la camaronera, la piscina solo ofrece sus piscinas con corrida activa; con **Todas**, ofrece las piscinas activas de todas las camaroneras, agrupadas por camaronera. Piscina y centro de costo se muestran por nombre, sin códigos. Cada línea elige su **centro de costo**: una etapa de esa corrida (10 Preparación, 30 Engorde…), con Engorde por defecto. El costo del alimento cae en esa etapa (migración 0020).

Estados: **Borrador → Grabado → Contabilizado**, o **Anulado** con motivo.

El pie del descargo muestra los totales como una factura: líneas, cantidad, kilos y **Total USD**. La pestaña **Stock** muestra código, producto, unidad, disponible y costo promedio USD.

## Atajos de teclado

| Tecla | Dónde | Hace |
|---|---|---|
| (al abrir) | — | El cursor queda en **Escanear o buscar producto** |
| Enter | Escáner o búsqueda | Agrega el producto (código exacto o de barras primero; si no, el resaltado) y salta a **Piscina** |
| ↑ ↓ | Búsqueda | Mueve el resaltado de la lista |
| Esc | Búsqueda | Limpia |
| Enter | Piscina | Pasa a **Cantidad** |
| Enter | Cantidad | Pasa a **kg** si la unidad no es kg; si no, vuelve al escáner |
| Enter | kg o costo | Vuelve al escáner para la siguiente línea |
| Tab | Grilla | Campo siguiente |
| Supr | Campo vacío de una línea | Borra la línea |
| Ctrl+S | Toda la pantalla | Guarda el borrador (no toca el stock) |
| Ctrl+Enter | Toda la pantalla | Graba el descargo |

Una línea nueva propone la piscina de la línea anterior (seleccionada: escribir la reemplaza) y trae la unidad y el costo promedio del ERP.

## Escáner

- Funciona cualquier lector que «escriba» como teclado y termine con Enter (USB o Bluetooth en modo HID). No hace falta configurar nada en la app.
- Lee el **código del ERP** o el **código de barras** del ERP (`prod_cod_barra`). Si el saco trae un código que no está en el ERP, se registra en el ERP.
- En tablet, conviene un lector Bluetooth: el campo de escaneo queda enfocado y el teclado en pantalla no estorba.

## Permisos

| | Campo | Administración |
|---|---|---|
| Crear y guardar borradores | ✓ (los suyos) | ✓ |
| Grabar | ✓ hasta el tope | ✓ sin tope |
| Anular borrador | ✓ (los suyos) | ✓ |
| Anular grabado | — | ✓ |
| Contabilizar | — | ✓ |
| Ver auditoría | — | ✓ |
| Ajustes › Descargo de bodega | — | ✓ |

## Sin señal y autoguardado

- Cada cambio queda en el equipo al instante; si se cierra la pestaña o se cae la señal, al volver se recupera lo escrito.
- Con cambios pendientes, se guarda en el servidor cada 30 s (indicador junto al número).
- Grabar necesita señal y que el ERP responda, porque valida el stock en ese momento.

## Decisiones simples marcadas como pendientes (TODO)

- **Stock mínimo**: la consulta no lo trae; se avisa (sin bloquear) cuando la salida deja el producto en cero. TODO: leer el mínimo del ERP si existe.
- **kg con otras unidades**: no se convierten; se escriben en la línea. TODO: tomarlos del ERP si tiene el peso por unidad.
- **Aprobado**: no hay aprobación de varios niveles; un descargo que pasa el tope de campo queda en borrador y lo graba la administración.
- **Escritura en el ERP**: el egreso se registra en el ERP aparte y se anota su número al contabilizar. TODO: generarlo desde la app cuando se defina la interfaz del ERP.
- El registro rápido de **Registrar › Alimento** sigue disponible y no descuenta stock; úsalo solo para alimento que no sale de bodega.

## Pruebas

- Unitarias: `lib/bodega.test.ts` (validaciones, búsqueda, escáner, duplicados, tope, período) y `agente/agente.test.mjs` (consulta fija, parámetros, agente).
- Base de datos: `supabase/tests/descargo_test.sql` (borrador, tope, stock del ERP, alimento y costo por etapa, anulación, contabilización, auditoría).
- E2E del flujo feliz contra una instalación de prueba: `scripts/e2e/descargo.e2e.mjs` (instrucciones en el archivo).
