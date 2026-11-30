# Simulación de 5 piscinas: análisis del sector camaronero ecuatoriano

Corte de la simulación: **30 de noviembre de 2026**. Empresa ficticia: *Camaronera Demo (simulación)*,
36,7 ha de espejo de agua, sistema **semi-intensivo** con siembra directa, alimentación diaria, recambio por
bombeo diésel y aireación eléctrica nocturna desde el día 40.

Los datos sirven para probar la app y hacer demostraciones con números creíbles. No son los datos de una
finca real. Cada supuesto indica si viene de una fuente publicada o si es una estimación propia.

## 1. Lo que dicen las fuentes

| Parámetro | Dato del sector | Fuente |
|---|---|---|
| Área en cultivo | 230.000–240.000 ha; ~35.000 estanques; un tercio del área produce el 80 % | [The Fish Site, 7-sep-2026](https://thefishsite.com/articles/ecuador-s-shrimp-industry-bigger-faster-and-still-growing); [GSA, 26-oct-2026](https://www.globalseafood.org/advocate/ecuadors-shrimp-growth-tilts-toward-technification/) |
| Densidad de siembra | 8–20 camarones/m²; finca semi-intensiva típica 13–15 juveniles/m², piscinas de ~8 ha | [The Fish Site 2026](https://thefishsite.com/articles/ecuador-s-shrimp-industry-bigger-faster-and-still-growing); [GSA 2018](https://www.globalseafood.org/advocate/demand-feeding-through-automatic-dispensing-systems/) |
| Días de ciclo | 3–4 meses a talla de mercado; 98–126 días en finca semi-intensiva | Mismas fuentes |
| Crecimiento | 0,95 g/sem (manual) a 2,1 g/sem (alimentación automática) | [GSA 2018](https://www.globalseafood.org/advocate/demand-feeding-through-automatic-dispensing-systems/) |
| Peso de cosecha | 17–21 g en el ensayo; el mercado paga más por 25–33 g | GSA 2018; Pescare 2026 |
| Supervivencia | 47–80 % según manejo (62 % y 80 % en ensayos de alimentación) | [GSA 2018](https://www.globalseafood.org/advocate/demand-feeding-through-automatic-dispensing-systems/); [GSA 2015](https://www.globalseafood.org/advocate/natural-feed-additive-improves-shrimp-productivity/) |
| FCA | 1,3–1,5 en finca; 1,2–1,4 en ensayos | Mismas fuentes |
| Costo de producción | ~USD 2,40/kg (≈ USD 1,09/lb) en Ecuador, frente a 5,32 en China y 2,99 en India | [KCH citando a The Economist, 9-sep-2026](https://kchcomunicacion.com/?p=534528) |
| Peso del alimento en el costo | Antes ~70 %; hoy 45–55 % en fincas eficientes; "hasta el 60 %" | [GSA 2026](https://www.globalseafood.org/advocate/ecuadors-shrimp-growth-tilts-toward-technification/); [Vistazo, 16-nov-2026](https://www.vistazo.com/negocios/sectores/2026-11-16-nutricion-balanceado-produccion-camaron-ecuatoriano-EB11323474) |
| Materias primas del balanceado | Harina de pescado USD 2.916/t (sep-2026, +65 % anual); aceite USD 4.100/t (+64 %) | [Primicias, 20-oct-2026](https://www.primicias.ec/economia/empresas/harina-pescado-precio-costos-incremento-camaron-exportaciones-ecuador-135309/) |
| Electricidad | Alto voltaje: USD 0,30/kWh (AV1) y 0,29 (AV2), oct–dic 2026; antes ~0,12 | [Vistazo, 1-oct-2026](https://www.vistazo.com/negocios/economia/2026-10-01-costos-electricidad-presionan-sector-camaronero-ecuatoriano-AH11256600); [SeafoodSource 2026](https://www.seafoodsource.com/news/-what-s-at-stake-is-the-ability-to-continue-operating-ecuador-s-shrimp-sector-faces-rising-electricity-costs-mandatory-power-disconnections) |
| Bombeo | 7–15 % del costo de producción; ~90 % del sector usa diésel para bombeo y aireación | [GSA 2018](https://www.globalseafood.org/advocate/energy-efficiency-pumping-systems-aquaculture-farms/); SeafoodSource 2026 |
| Mano de obra | Salario básico 2026: USD 482/mes | [El Universo, 15-dic-2025](https://www.eluniverso.com/noticias/economia/salario-basico-unificado-2026-482-ecuador-servicio-incrementos-multas-nota/) |
| Precio a pie de finca (sem. 38-2026) | Talla 30/kg: USD 3,40/kg; 50/kg: 2,70; 80/kg: 2,00 | [Pescare / Shrimp Insights, 22-sep-2026](https://pescare.com.ar/camaron-de-cultivo-ecuador-mantiene-los-precios-mas-bajos-y-tailandia-sube/) |
| Precio referencial 30-40 | USD 4.190/t (28-sep-2026), USD 710 menos que en marzo | [Primicias, 19-oct-2026](https://www.primicias.ec/economia/camaron-ecuatoriano-exportaciones-record-precios-costos-altos-135212/) |
| Precio medio de exportación | USD 2,32/lb a mayo de 2026 | [El Comercio, nov-2026](https://www.elcomercio.com/actualidad/negocios/el-nino-riesgo-110-000-hectareas-camaron-ecuatoriano-ventas-record/) |

**Lo que no encontré publicado** con fuente verificable: el precio del saco de balanceado, el precio de la
larva por millar y una tabla oficial de precios por gramaje. Para esos valores usé estimaciones
(marcadas abajo) que conviene contrastar con facturas reales de una camaronera.

## 2. Supuestos de la simulación

| Supuesto | Valor | Origen |
|---|---|---|
| Densidad | 12 camarones/m² (120.000/ha) | Dentro del rango 8–20 de la fuente |
| Peso de siembra | 0,01 g (PL12, siembra directa) | Estimación |
| Crecimiento | 2,5 g al día 30; luego ~1,9 g/sem decreciendo a ~1,7 | Dentro del rango 0,95–2,1 g/sem |
| Supervivencia final | ~64–66 % a 117 días, con la mortalidad concentrada en el primer mes | Rango de ensayos 47–80 % |
| Tasa de alimentación | 30 % de la biomasa/día a 0,01 g bajando a 2 % a 25 g | Tabla típica de engorde (estimación) |
| Balanceado | Inicial 40 % prot.: USD 1,55/kg (días 1–30); engorde 35 %: USD 1,05/kg | **Estimación** (no hallé precio publicado) |
| Larva | USD 2,20 por millar | **Estimación** (no hallé precio publicado) |
| Mano de obra | USD 3,20/ha·día | SBU USD 482 + beneficios ≈ USD 690/mes; 1 trabajador por ~7 ha |
| Combustible (bombeo) | USD 3,10/ha·día | Estimación coherente con el 7–15 % del costo de la fuente |
| Energía (aireación) | 14 kWh/ha·día × USD 0,29 desde el día 40 | Tarifa AV oct–dic 2026; consumo estimado (~3 HP/ha, 6 h) |
| Insumos | USD 1,60/ha·día (probióticos, cal, fertilizante) | Estimación |
| Preparación de piscina | USD 95/ha antes de sembrar | Estimación |
| Precio de venta | USD/lb entero según gramaje: 12 g 0,91 · 15 g 1,02 · 20 g 1,22 · 25 g 1,38 · 28 g 1,45 · 33 g 1,54 | Anclado en Pescare sem. 38-2026 (pie de finca) |
| Raleo | 30 % de la población entre los días 92 y 95 | Práctica común para liberar biomasa |
| Calidad de agua | Lectura a las 05:30 cada 2 días; OD ~3,3–4,3 mg/L con ~4 % de eventos bajo 3 mg/L; pH ~7,9; 27 °C; 22 ppt | Estimación; los eventos bajos prueban las alertas |

## 3. Las 5 piscinas al 30-nov-2026

Indicadores calculados con la misma fórmula de la app (`lib/kpis.ts`).

| Piscina | Etapa | ha | Siembra | Días | Peso (g) | Superv. | Biomasa en pie (lb) | Cosechado (lb) | FCA | Costo acumulado | Costo/lb | Costo/ha·día |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| PS-01 | Recién sembrada | 6,5 | 21-nov | 9 | 0,04 | 92 % | 63 | — | — | USD 2.863 | — | 48,9 |
| PS-02 | Engorde temprano | 8,0 | 26-oct | 35 | 3,9 | 75 % | 6.117 | — | 0,70 | USD 7.810 | 1,28 | 27,9 |
| PS-03 | Engorde medio | 7,2 | 28-sep | 63 | 11,6 | 68 % | 14.884 | — | 0,96 | USD 14.345 | 0,96 | 31,6 |
| PS-04 | Precosecha (raleo hecho) | 9,0 | 24-ago | 98 | 20,3 | 65 % | 22.131 | 8.741 | 1,28 | USD 32.069 | 1,04 | 36,4 |
| PS-05 | Cosechada (cerrada 15-nov) | 6,0 | 21-jul | 117 | 26,4 final | 66 % | — | 25.694 | 1,33 | USD 26.382 | 1,03 | 37,6 |

PS-05, el ciclo completo, da **4.282 lb/ha**, FCA 1,33, costo **USD 1,03/lb** (la fuente da ~1,09) e
ingresos de USD 35.153 a un precio medio de USD 1,37/lb, con margen de **USD 8.771** (25 %).
Ese margen es bajo frente a años anteriores, en línea con los precios presionados de 2026.

Estructura del costo de PS-05: alimento 64 %, mano de obra 9 %, combustible 8 %, energía 7 %, larva 6 %,
insumos 4 %, preparación 2 %. El alimento queda algo por encima del 45–60 % de las fuentes; bajar el
precio del balanceado a ~USD 0,95/kg lo deja en ~60 %.

En PS-01 el costo por libra y el FCA no tienen sentido todavía (9 días, casi sin biomasa). En PS-02 y PS-03
un FCA menor a 1 es normal al inicio, porque el camarón aprovecha la productividad natural de la piscina.

## 4. Qué se carga

| Tabla | Filas |
|---|---|
| Piscinas | 5 (4 activas, 1 seca) |
| Ciclos | 5 (4 abiertos, 1 cerrado) |
| Alimentación diaria | 321 |
| Calidad de agua | 159 |
| Muestreos semanales (peso y población) | 45 |
| Cosechas | 3 (2 raleos y 1 cosecha final) |
| Gastos semanales por categoría | 171 |

## 5. Hallazgo en la app al cargar los datos

Con raleos, la app calculaba mal tres indicadores: la supervivencia caía (PS-04 mostraba 46 % en vez de
65 %), el FCA subía (1,78 en vez de 1,28) y el costo por libra de un ciclo abierto se dividía solo entre
lo raleado (USD 3,67/lb en vez de 1,04). El mismo cambio corrige `lib/kpis.ts` para sumar lo cosechado a lo
que está en pie y agrega pruebas.

## 6. Pendiente de validar con datos reales

1. Precio del balanceado por saco y por tipo (facturas de un cliente o cotización de un distribuidor).
2. Precio de la larva por millar según laboratorio y genética.
3. Tabla de precios por gramaje de una empacadora en la semana actual (cambia cada semana).
4. Consumo real de diésel y kWh por hectárea de una finca con aireación.
