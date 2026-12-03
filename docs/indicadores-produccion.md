# Indicadores de producción y registros de campo

Cómo calcula Acuimachala los indicadores de un ciclo (`lib/kpis.ts`) y cómo se validan los registros (`lib/registro.ts`). Referencia: camarón blanco (*Litopenaeus vannamei*), cultivo semi-intensivo en Ecuador.

## Fórmulas

| Indicador | Fórmula | Notas |
|---|---|---|
| Días de cultivo | fecha de hoy (o de cierre) − fecha de siembra | |
| Densidad de siembra | larvas sembradas ÷ (hectáreas × 10.000) | animales por m² |
| Población | último conteo con atarraya − animales raleados después del conteo | sin conteo se usa lo sembrado y se indica "sin conteo" |
| Supervivencia | (animales vivos en el conteo + raleados antes del conteo) ÷ sembrados | en ciclo cerrado: animales cosechados ÷ sembrados. Sin conteo: no se muestra |
| Animales de una cosecha | libras × 453,592 ÷ peso promedio (g) | si la cosecha no trae peso, se usa el del último muestreo |
| Peso promedio | último muestreo; en ciclo cerrado, el promedio ponderado de lo cosechado | |
| Biomasa en pie | población × peso promedio | en ciclo cerrado, libras cosechadas |
| Producido | biomasa en pie + libras ya raleadas | |
| FCR (conversión alimenticia) | kg de alimento ÷ (kg producidos − kg sembrados) | kg sembrados = larvas × peso de siembra |
| Crecimiento semanal | (peso último − peso anterior) ÷ días entre muestreos × 7 | |
| Rendimiento | libras producidas ÷ hectáreas | |
| Costo por libra | (larva + alimento + costos del ciclo + costos prorrateados) ÷ libras producidas | los prorrateados son los costos de todos los ciclos activos que el prorrateo le asignó |
| Totales de la finca | FCR y costo por libra ponderados por lo producido; supervivencia ponderada por larvas sembradas | solo piscinas con conteo |

## Lo que se corrigió (dic. 2026)

1. **Raleos después del último conteo.** La población en pie no descontaba los animales raleados después del muestreo de población. La biomasa quedaba inflada y el raleo se contaba dos veces en lo producido, lo que bajaba el FCR y el costo por libra.
2. **Supervivencia sin conteo.** Sin muestreo de población la app mostraba 100 %. Ahora dice "sin conteo", y la biomasa y el FCR se marcan como estimados con lo sembrado.
3. **Supervivencia de la finca.** Se promediaba por hectáreas; ahora se pondera por larvas sembradas, que es lo correcto, y deja fuera las piscinas sin conteo.
4. **Cosechas sin peso.** En un ciclo cerrado sin talla en las cosechas, la supervivencia se calculaba con el último conteo. Ahora se cuentan los animales con el peso del último muestreo.
5. **Peso final.** En ciclo cerrado se muestra el peso promedio de lo cosechado, no el del último muestreo.

## Muestreo, grameo y población

En campo se hacen dos cosas distintas que la app guardaba como una sola:

- **Grameo** (semanal): se pesa una muestra de la atarraya para conocer el peso promedio y el crecimiento. Ahora se escriben los animales pesados y el peso total de la muestra, y la app calcula el promedio (evita errores de división a mano).
- **Muestreo de población** (cada 2 a 4 semanas): lances de atarraya repartidos por la piscina. Se escriben lances, área de la atarraya y animales capturados; la app calcula densidad (animales/m²) y población (densidad × área de la piscina).

Los dos van en el mismo registro: el grameo es obligatorio y la población es opcional. Así, un grameo sin conteo no cambia la supervivencia. Las columnas nuevas vienen en la migración `0010_muestreo_detalle.sql`; si aún no se ejecuta, los registros se guardan igual pero sin ese detalle.

## Validación de registros

Cada campo tiene un rango **imposible** (no se guarda) y uno **habitual** (se pide confirmar). Además:

- Fechas: ni futuras ni anteriores a la siembra.
- Alimento: más de 600 kg/ha en un día no se acepta; más de 150 kg/ha pide confirmación. Si el costo da menos de USD 0,4 o más de 3,5 por kg, avisa (suele ser el precio por kg escrito como total).
- Muestreo: la población no puede superar lo sembrado; avisa supervivencia menor a 25 %, crecimiento mayor a 4 g por semana o un peso 10 % menor que el muestreo anterior.
- Agua: oxígeno 0–25 mg/L, pH 3–12, temperatura 10–42 °C, salinidad 0–70 ppt, recambio 0–100 %. Habitual: oxígeno 2–14, pH 6,5–9,5, temperatura 20–35.
- Cosecha: avisa más de 15.000 lb/ha.

Los mismos límites imposibles están en la base de datos (migración 0010) para registros nuevos.

## Numeración, edición y anulación (migración 0011)

- Cada registro recibe un número correlativo por empresa y tipo al guardarse: `ALI` alimentación, `AGU` calidad de agua, `MUE` muestreo, `COS` cosecha, `GAS` costo (antes gasto; se conserva el prefijo para no cortar la numeración ni los documentos ya enviados al ERP) (por ejemplo `ALI-000123`). Lo asigna la base de datos; no se puede cambiar, repetir ni saltar, ni siquiera con los registros que se envían desde Campo sin señal.
- Los registros no se borran: se **anulan** con un motivo. Un registro anulado conserva su número, se ve tachado en el Historial y deja de contar en los indicadores y en Costos. La administración puede reactivarlo.
- **Quién corrige:** quien hizo el registro, durante 2 días (alimentación, agua y muestreos); la administración, siempre. Cosechas y gastos, solo la administración.
- Cada corrección, anulación o reactivación queda en `record_history` (quién, cuándo, valor anterior y nuevo) y se ve en el panel del registro.
- El número de alimentación y de gasto (o la factura del gasto) viaja como documento al libro de Costos y al ERP.
- En el Historial del ciclo, el número de cada fila abre el registro en el panel lateral para verlo, corregirlo o anularlo. El Excel del ciclo trae todos los campos, el número y el estado.

## Costos por etapa (migración 0012)

Desde la estructura de 5 niveles (0009), la corrida agrupa sus etapas y los costos se cargan en una etapa. El alimento va a Engorde (30). El gasto va a la etapa elegida en el formulario; si se deja en "Automática", va a Preparación (10) cuando la fecha es anterior a la siembra y a Engorde (30) en los demás casos. La larva sigue yendo a Siembra (20).

## Registro de costos (migración 0013)

"Gastos" pasa a llamarse **Costos**. Se registran en Costos › Registro de costos o en la pestaña Registrar del ciclo, con:

- **Asignación del costo.** *Costo para ciclo específico*: va a la etapa elegida de esa corrida (automática como en 0012). *Aplicar a todos los ciclos activos*: es un costo indirecto; va al centro de servicio de la camaronera (901 Administración; 902 Mantenimiento; 903 Bombeo y canales para energía y combustible) y el prorrateo del mes se vuelve a correr solo al guardar, corregir o anular. Si el centro no tiene regla, se crea una por hectáreas-día hacia Engorde (30); si ya tiene una, se usa esa.
- **Categoría.** 13 base (Aditivos, Aireador, Alimento, Bombeo, Diesel, Labor, Larva, Mantenimiento, Materiales varios, Otro, Trabajador, Transporte, Utilidades) y las propias, que se agregan con "+" eligiendo su tipo de costo y se quitan con la papelera (los costos ya registrados la conservan). La categoría define el elemento del libro de Costos.
- **Proveedor** (catálogo con "+"; los escritos a mano antes pasan al catálogo), **forma de pago**, **N° de factura** y **¿Recurrente?** (el botón "Copiar recurrentes" los copia al mes siguiente).

El costo por libra del ciclo suma lo que el prorrateo le asignó (`cycle_indirect_cost`).
