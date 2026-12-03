# Descargo de alimento (bodega)

Registro del alimento que sale de la bodega, con el stock leído del ERP. Menú **Registrar › Descargo de bodega** (`/bodega`).

## Puesta en marcha (una vez)

1. Ejecutar `supabase/migrations/0018_descargo_alimento.sql` en el editor SQL de Supabase.
2. Actualizar el agente de la red interna a la **versión 1.1** (carpeta `agente/`): copia `agente.mjs` y `package.json` y reinicia el servicio (`nssm restart AcuimachalaAgente`). La 1.0 responde «versión anterior» al pedir inventario.
3. **Bodega › Ajustes** (administración):
   - Conexión del ERP (la de *Ajustes › Conexiones*), empresa (`prod_cod_empr`) y sucursal (`prod_cod_sucu`).
   - Tope por descargo para el personal de campo (opcional).
   - Bodegas: código del ERP (`prbo_cod_bode`), nombre y camaronera.
4. Por producto (desde **Stock › Ajustar**): unidad del stock en el ERP (saco o kg), kg por saco (25 por omisión), stock mínimo y código de barras.

## Cómo funciona

- **Stock**: la app pregunta al ERP con una consulta fija y de solo lectura (`saeprod` + `saeprbo` y sus líneas, grupos, categorías y marcas). Solo viajan empresa, sucursal, bodega y, al confirmar, los códigos del descargo. El agente no acepta SQL.
- **Disponible** = stock del ERP − lo confirmado en la app que todavía no se registró en el ERP (estado *Confirmado*).
- **Confirmar** (una sola transacción en la base): revisa obligatorios, mes abierto en Costos, tope y stock (leído del ERP en ese momento); crea un registro de alimento **ALI** por línea en su piscina (con el documento `DA-000001` en «Egreso de bodega»), el costo cae en la etapa 30 Engorde, y anota la salida en el kardex de la app.
- **Contabilizar** (administración): cuando el egreso ya está en el ERP, se anota su número; desde ahí el descargo deja de restarse del stock del ERP.
- **Anular** con motivo: un borrador lo anula quien lo creó o la administración; uno confirmado, solo la administración, y anula sus registros de alimento, saca el costo y devuelve la cantidad en el kardex. Un contabilizado se corrige en el ERP.
- El alimento que viene de un descargo no se edita suelto en el historial: se corrige anulando el descargo.
- **Auditoría**: crear, editar, confirmar (con el stock del ERP usado), contabilizar y anular quedan en `record_history`; la administración la ve al pie de cada descargo.

Estados: **Borrador → Confirmado → Contabilizado**, o **Anulado** con motivo.

## Atajos de teclado

| Tecla | Dónde | Hace |
|---|---|---|
| (al abrir) | — | El cursor queda en **Escanear o buscar producto** |
| Enter | Escáner o búsqueda | Agrega el producto (código exacto o de barras primero; si no, el resaltado) y salta a **Piscina** |
| ↑ ↓ | Búsqueda | Mueve el resaltado de la lista |
| Esc | Búsqueda | Limpia |
| Enter | Piscina | Pasa a **Cantidad** |
| Enter | Cantidad, kg o costo | Vuelve al escáner para la siguiente línea |
| Tab | Grilla | Campo siguiente |
| Supr | Campo vacío de una línea | Borra la línea |
| Ctrl+S | Toda la pantalla | Guarda el borrador (no toca el stock) |
| Ctrl+Enter | Toda la pantalla | Confirma el descargo |

Una línea nueva propone la piscina de la línea anterior (seleccionada: escribir la reemplaza) y el último costo usado del producto. Los kg salen de cantidad × kg por saco, salvo que se escriban.

## Escáner

- Funciona cualquier lector que «escriba» como teclado y termine con Enter (USB o Bluetooth en modo HID). No hace falta configurar nada en la app.
- Lee el **código del ERP** o el **código de barras** guardado en el producto. Si el saco trae un código que no está en el ERP, regístralo en *Stock › Ajustar*.
- En tablet, conviene un lector Bluetooth: el campo de escaneo queda enfocado y el teclado en pantalla no estorba.

## Permisos

| | Campo | Administración |
|---|---|---|
| Crear y guardar borradores | ✓ (los suyos) | ✓ |
| Confirmar | ✓ hasta el tope | ✓ sin tope |
| Anular borrador | ✓ (los suyos) | ✓ |
| Anular confirmado | — | ✓ |
| Contabilizar | — | ✓ |
| Ver auditoría | — | ✓ |
| Ajustes de bodega | — | ✓ |

## Sin señal y autoguardado

- Cada cambio queda en el equipo al instante; si se cierra la pestaña o se cae la señal, al volver se recupera lo escrito.
- Con cambios pendientes, se guarda en el servidor cada 30 s (indicador junto al número).
- Confirmar necesita señal y que el ERP responda, porque valida el stock en ese momento.

## Decisiones simples marcadas como pendientes (TODO)

- **Costo unitario**: la consulta del ERP no trae costo; se propone el último usado (o el ajustado en el producto) y se puede cambiar. TODO: tomar el costo promedio del ERP cuando se confirme la columna.
- **Aprobado**: no hay aprobación de varios niveles; un descargo que pasa el tope de campo queda en borrador y lo confirma la administración.
- **Escritura en el ERP**: el egreso se registra en el ERP aparte y se anota su número al contabilizar. TODO: generarlo desde la app cuando se defina la interfaz del ERP.
- El registro rápido de **Registrar › Alimento** sigue disponible y no descuenta stock; úsalo solo para alimento que no sale de bodega.

## Pruebas

- Unitarias: `lib/bodega.test.ts` (validaciones, búsqueda, escáner, duplicados, tope, período) y `agente/agente.test.mjs` (consulta fija, parámetros, agente).
- Base de datos: `supabase/tests/descargo_test.sql` (borrador, tope, stock con comprometido, alimento y costo, kardex, anulación, contabilización, auditoría).
- E2E del flujo feliz contra una instalación de prueba: `scripts/e2e/descargo.e2e.mjs` (instrucciones en el archivo).
