# Acuimachala · Sistema de diseño

**Dirección:** *Industrial Precision Minimalism*. Es un sistema de gestión interno para camaroneras, integrable con otras plataformas (ERP), con dos tipos de usuario:

- **Gerencia:** necesita ver de inmediato biomasa, FCR, costo por libra y alertas críticas.
- **Biólogos y campo:** necesitan registrar rápido y leer bien bajo el sol.

Base neutra, tipografía con jerarquía marcada, cifras tabulares, bordes de 1 px, un solo color de marca y estados que se distinguen a la primera.

Generado con la skill `ui-ux-pro-max` (`.claude/skills/ui-ux-pro-max`). Consultas usadas:

```bash
python3 .claude/skills/ui-ux-pro-max/scripts/search.py "B2B SaaS aquaculture operations analytics dashboard industrial precision minimal" --design-system --density 8 --variance 3 --motion 2
python3 .claude/skills/ui-ux-pro-max/scripts/search.py "teal ocean marine data dashboard" --domain color
python3 .claude/skills/ui-ux-pro-max/scripts/search.py "Inter Geist dashboard data precision" --domain typography
python3 .claude/skills/ui-ux-pro-max/scripts/search.py "drawer side panel focus trap" --domain ux
python3 .claude/skills/ui-ux-pro-max/scripts/search.py "bento grid" --domain style
```

**Marca (16 dic 2026): dirección Zafiro & Blanco Roto**, rebranding corporativo basado en **Azul Zafiro (`#0366B4`)** y **Blanco Roto (`#F2F0EF`)** con soporte completo para modo claro y modo oscuro verificado en WCAG 2.1 AA/AAA; títulos en Plus Jakarta Sans; logo con camarón (`BrandLogo`; ícono de la app en `public/icon.svg` + PNGs de PWA en `#0366B4` / `#F2F0EF`). Reemplaza la paleta Pacífico inicial (azul marino + coral).

La skill propuso el estilo **Minimalism & Swiss** y la densidad **8/10 (dashboard)**. Su paleta por defecto era azul con acento naranja; la cambiamos por su variante **GIS / Web Map Dashboard**, que usa teal y slate. Esa variante cumple el pedido de evitar azules saturados y encaja con el sector acuícola. Como tipografía se usa su perfil de una sola familia con **Inter**.

---

## Reglas de marca (obligatorias)

Estas reglas mantienen el orden en logo, tipografía, colores y diseño. Todo cambio de interfaz las respeta; si alguna no sirve, se cambia aquí primero y luego en el código.

### Logo
- La marca se muestra **solo** con `components/BrandLogo.tsx`. No se usan imágenes del logo completo ni se arma el logo a mano.
- Composición **asimétrica**: el camarón (`assets/acuimachala-mark.png`) a la izquierda; a su derecha, alineados a la izquierda, el nombre y el eslogan. El bloque de texto queda centrado en la altura del camarón.
- Nombre: "Acui" en blanco (o `#0D1B2A` sobre fondo claro / `#F2F0EF`) y "machala" en blanco roto (`#F2F0EF` sobre `#0366B4`, 5,19:1 AA; o `#024F8C` / `#63B3F7` sobre fondos claros u oscuros). Plus Jakarta Sans 800, −0,03em.
- Eslogan: "Control total, dentro y fuera de la piscina" (`APP_SLOGAN` en `lib/brand.ts`), en **texto**, Inter 600, mayúsculas, +0,08em, en dos líneas cortadas en la coma. Nunca dentro de una imagen.
- Tamaños fijos por variante: `lg` (ingreso), `md` (cabeceras), `sm` (pie y pantallas sueltas). No se escala con `width` ni `transform`.
- El eslogan solo aparece donde se lee a 10 px o más. En la cabecera del celular se muestran solo camarón y nombre.
- Tono `dark` sobre Azul Zafiro (`#0366B4`); tono `light` sobre blanco, bruma o Blanco Roto (`#F2F0EF`). El camarón no se recolorea ni se recorta.
- El ícono de la app (`public/icon.svg`, `IconLogo`) es la versión mínima para pestañas e íconos instalados; no reemplaza al logo en pantallas.

### Tipografía
- Solo dos familias, ambas con `next/font`: **Plus Jakarta Sans** (`--font-display`) para títulos, nombre de la marca y frases de portada; **Inter** (`--font-sans`) para todo lo demás: cuerpo, etiquetas, eslogan, botones y cifras.
- Ninguna otra fuente, ni siquiera dentro de imágenes con texto. Si una pieza lleva texto, se escribe en HTML.
- Las cifras siempre en Inter con `tabular-nums`.
- Tamaños solo de la escala `--text-*`; pesos 400, 500, 600 (Inter) y 600, 700, 800 (Jakarta).

### Color
- Solo los tokens de `:root` y `:root[data-theme="dark"]` en `app/globals.css`. No se escriben colores hexadecimales en componentes ni estilos en línea.
- **Arquitectura Tonal 60-30-10 (OKLCH):**
  - **Modo Claro · ERP 1:** menú lateral Azul Zafiro (`#0366B4`), barra ERP full-bleed `#E8F1FA` con píldora `#0366B4`, lienzo Blanco Roto (`#F2F0EF`) y tarjetas blancas (`#FFFFFF`) con bordes `#DCD8D4`.
  - **Modo Claro · ERP 2:** menú lateral Blanco Roto (`#F2F0EF`) con franja superior `#57534E`, barra ERP full-bleed `#F7F5F3` con píldora `#292524`, lienzo piedra suave (`#E9E6E2`) y tarjetas blancas (`#FFFFFF`) — tres escalones de luminosidad sin gris-sobre-gris.
  - **Modo Oscuro · ERP 1:** menú lateral Zafiro Nocturno (`#0B2036`, matiz `253°`) con franja superior `#0366B4`, barra ERP full-bleed `#0F2640`, lienzo `#0C1118` y tarjetas `#141B24`.
  - **Modo Oscuro · ERP 2:** menú lateral Carbón Cálido (`#1E1C1A`, derivado OKLCH de `#F2F0EF` matiz `45°`) con franja superior `#F2F0EF`, barra ERP full-bleed `#242220` con píldora `#F2F0EF`/`#1C1917`, lienzo `#111110` y tarjetas `#1A1918` (cero choque de brillo nocturno).
- **Acento único unificado:** `--accent` (`#0366B4` claro / `#60B2F8` oscuro) gobierna pestaña activa (`--selection-bg`), botones primarios, enlaces y barras de porcentaje (`.tree-bar`).
- Los estados usan solo sus colores semánticos y siempre llevan texto.
- Contraste mínimo 4,5:1 en texto y 3:1 en bordes de casillas e íconos (28/28 pares verificados WCAG AA/AAA).

### Diseño
- Toda pantalla usa los componentes de la sección 3 (`page-head`, `panel`, `bento`, `table.data`, `Drawer`, `Flash`…) antes de crear uno nuevo. Un componente nuevo se documenta aquí.
- Espaciado solo con `--space-*`; esquinas con `--radius-*`; bordes de 1 px; sin sombras salvo en capas flotantes.
- Antes de publicar, la pantalla pasa la lista de control de la sección 5 en PC (1440 px) y celular (390 px).
- El tema oscuro usa los mismos roles semánticos: superficies, texto, bordes y estados se redefinen por `data-theme="dark"`; no se agregan colores hexadecimales en componentes. La preferencia se guarda localmente y respeta `prefers-color-scheme` hasta que el usuario elija.
- El selector de tema está disponible en la app, la página pública y las pantallas de ingreso, recuperación, nueva contraseña y creación de camaronera.

---

## 1. Diagnóstico: 5 puntos de fricción (estado al 1 dic 2026, tras las Fases 1 a 3)

| # | Fricción | Quién la sufre | Solución en el piloto |
|---|---|---|---|
| 1 | **El Inicio no escala.** Una tarjeta por piscina funciona con 5, pero con 20 a 60 piscinas obliga a desplazarse mucho y no permite comparar. | Gerencia | Tabla densa "Control de piscinas", ordenada por gravedad, con filtros por estado y una mini curva de peso en cada fila. |
| 2 | **Números sueltos, sin contexto.** Los totales no muestran tendencia ni rentabilidad, y el costo por libra solo aparecía en "Ver tabla". | Gerencia | Bento con biomasa, FCR de la finca y costo por libra (ponderados, no promedio simple) y alimento de 7 días con tendencia y variación. |
| 3 | **Las alertas solo cubrían el agua.** No había aviso por caída de supervivencia ni por cambios en el consumo de alimento, que suelen anticipar problemas. | Gerencia y biólogos | `lib/dashboard.ts`: supervivencia que cae 10 puntos o más pasa a **Atender ya**; 2 días sin alimento o una caída del 40 % frente al promedio de 7 días pasa a **Revisar**. |
| 4 | **Para ver el detalle había que salir.** Abrir una piscina llevaba a otra página larga y se perdía la vista general. Desde el Inicio no se podía registrar directo. | Ambos | Panel lateral (*drawer*), que en el celular sube desde abajo, con indicadores, agua, dinero y tendencias. Acción **Registrar** que abre Campo con la piscina ya elegida (`/campo?ciclo=…`). |
| 5 | **Estilo con poca jerarquía.** Tintes de color en todas partes, sombras, bordes de color gruesos, etiquetas grises pequeñas y cifras no alineadas. | Ambos, sobre todo al sol | Tokens nuevos: neutros slate, azul Pacífico y océano para marca/acciones, estados semánticos claros, Inter con cifras tabulares, bordes de 1 px y sin sombras en superficies. |

---

## 2. Tokens

Todos están en `app/globals.css` (`:root`). Los nombres antiguos (`--bg`, `--card`, `--text`, `--muted`, `--line`, `--accent`…) ahora apuntan a la escala nueva, así que todas las pantallas heredan el sistema sin cambiar su código.

### Color

| Rol | Token | Valor | Contraste | Uso |
|---|---|---|---|---|
| Fondo app | `--bg` | `#F6F8FB` (bruma) | — | Lienzo |
| Superficie | `--card` | `#ffffff` | — | Paneles, tarjetas |
| Superficie 2 | `--surface-2` | `#f1f5f9` | — | Hover, contadores |
| Texto | `--text` | `#0f172a` (slate-900) | 17,9:1 | Títulos y cifras |
| Texto 2 | `--text-2` | `#334155` | 10,4:1 | Texto de apoyo |
| Atenuado | `--muted` | `#475569` | 7,6:1 | Etiquetas (supera AA, apto para sol) |
| Sutil | `--subtle` | `#64748b` | 4,8:1 | Solo texto no esencial |
| Borde | `--line` | `#e2e8f0` | — | Divisiones de 1 px |
| Borde fuerte | `--line-strong` | `#cbd5e1` | — | Hover de bordes |
| Borde de campo | `--field-border` | `#64748b` | 4,8:1 | Casillas: se ven al sol (mínimo 3:1) |
| **Marca** | `--brand-ink` | `#0B2A4A` (azul Pacífico) | 14,5:1 | Cabecera, logo, bandas de la página pública |
| **Primario** | `--accent` | `#0F4C81` (océano) | 8,9:1 | Botones, enlaces, línea de datos |
| Primario hover | `--accent-strong` | `#0B3C66` | 11,3:1 | |
| Primario suave | `--accent-soft` | `#EEF4FA` | — | Fila seleccionada, menú activo |
| Acento de marca | `--brand-accent` / `--brand-accent-text` | `#E8613C` / `#B8431F` | 3,4:1 / 5,4:1 | Solo el símbolo y realces de marca; **nunca** un estado |
| Crítico | `--error` / `--error-bg` / `--crit-dot` | `#b91c1c` / `#fef2f2` / `#dc2626` | 5,9:1 | Oxígeno bajo, caída de supervivencia |
| Advertencia | `--warn` / `--warn-bg` / `--warn-dot` | `#92400e` / `#fffbeb` / `#d97706` | 6,8:1 | Falta información, alimento anómalo |
| Correcto | `--ok` / `--ok-bg` / `--ok-dot` | `#047857` / `#ecfdf5` / `#059669` | 5,2:1 | Al día |

**Reglas**
- El color de marca se usa solo en acciones y en la serie de datos. Los estados usan solo sus colores semánticos.
- Un estado nunca se comunica solo con color: siempre lleva texto ("Atender ya", "Revisar", "Al día") y un punto.
- Sin degradados. La cabecera de la app y las bandas de la página pública van en azul Pacífico; el contenido usa las superficies semánticas del tema claro u oscuro.
- El coral es de la marca: no se usa para alertas ni estados, que conservan sus colores semánticos.

### Tipografía

- **Inter** (SIL OFL) cargada con `next/font` y servida desde el propio sitio. Variable `--font-sans`.
- **Plus Jakarta Sans** (SIL OFL) para títulos y logotipo (`--font-heading`, usada vía `--font-display`). Las cifras siempre en Inter.
- `font-variant-numeric: tabular-nums` es **obligatorio** en tablas, `.num`, `.tile-value`, `.metric dd` y casillas numéricas.
- Las casillas usan 16 px para que iOS no haga zoom al escribir.

| Token | Tamaño | Uso |
|---|---|---|
| `--text-xs` | 12 px | Etiquetas en mayúsculas (+0,06em), pie de panel |
| `--text-sm` | 13 px | Celdas de tabla, texto secundario |
| `--text-base` | 15 px | Cuerpo |
| `--text-md` | 16 px | Títulos de sección, casillas |
| `--text-lg` | 18 px | Título del panel lateral |
| `--text-xl` | 24 px | Título de página (650, −0,02em) |
| métrica | 28 px | Valor de tile (650, −0,02em) con unidad de 13 px atenuada |

### Espaciado (base 4 px)

`--space-1` 4 · `--space-2` 8 · `--space-3` 12 · `--space-4` 16 · `--space-5` 20 · `--space-6` 24 · `--space-8` 32 · `--space-10` 40

La densidad es de dashboard: separación de 12 px entre tiles y celdas de 10 a 12 px de alto, con zonas táctiles de al menos 44 px (40 px en acciones secundarias de la cabecera).

### Forma y profundidad

- Esquinas: `--radius-sm` 6 px (botones, chips de estado), `--radius` 8 px (cuadrículas de métricas), `--radius-lg` 12 px (paneles y tiles).
- Bordes de **1 px** `--line`. **Sin sombra** en superficies (`--shadow-sm: none`). La sombra solo va en capas que flotan: `--shadow-overlay` (panel lateral).
- Movimiento: `--ease` con 150 a 200 ms. Se respeta `prefers-reduced-motion`.

---

## 3. Componentes

| Componente | Archivo / clase | Notas |
|---|---|---|
| Encabezado de página | `.page-head`, `.page-sub`, `.page-actions` | Título, contexto (empresa · fecha · conteo) y acciones a la derecha |
| Tile de bento | `.bento`, `.tile`, `.tile-wide`, `.tile-label`, `.tile-value`, `.tile-foot` | 2 columnas en el celular, 6 en computadora |
| Sparkline | `components/Sparkline.tsx` | SVG en el servidor y decorativo (`aria-hidden`): la cifra al lado es el dato |
| Panel | `.panel`, `.panel-head`, `.panel-foot`, `.count` | Contenedor con borde y cabecera |
| Lista de alertas | `.alert-list` | Punto + piscina + motivo + estado; cada fila abre el detalle |
| Chips de filtro | `.chips` (`aria-current`) | Filtran por la dirección (`?estado=`) |
| Tabla de piscinas | `table.ponds`, `.row-link`, `.hide-sm` | Toda la fila es clicable, con foco visible en la fila. En el celular se ocultan las columnas secundarias |
| Estado | `.status.rojo / .amarillo / .verde / .neutral`, `.dot.*` | Siempre con texto |
| Panel lateral | `components/Drawer.tsx`, `.drawer*` | Se abre por la dirección (en el Inicio, `?ver=`; `?piscina=` es el filtro). Esc o el fondo lo cierran, mantiene el foco dentro y lo devuelve al cerrar. En el celular es una hoja de abajo |
| Listado con filtros | `app/(app)/diarios/DiariosLista.tsx`, `.tile-btn`, `.lista-head`, `.lista-filtros`, `.seg-inline`, `.th-sort`, `.menu-mas` | Tarjetas de resumen que filtran (`aria-pressed`), buscador, chips de tipo, vista y orden por columna en el cliente; cada fila abre el panel lateral (`?ver=`). En el celular, estado y valor bajan a la celda principal (`.show-sm`, `.lista-sm`). Acciones secundarias en el menú «Más» (`details` nativo) |
| Columnas ajustables | `components/ColumnResize.tsx` (`useColumnWidths`, `ColResizer`), `table.tabla-ajustable`, `.col-resize` | `table-layout: fixed` al 100 %: una columna sin ancho se queda con el resto, sin barra horizontal; texto cortado con «…» y `title`. Asa en el borde del encabezado (arrastrar, doble clic, flechas); anchos en `localStorage` |
| Panel lateral ancho | `Drawer wide`, `.drawer-wide`, `.drawer-meta`, `.drawer-sec`, `.drawer-acciones` | 760 px en computadora para detalles con tablas (líneas de un diario) |
| Cuadrícula de métricas | `.metric-grid`, `.metric`, `.is-bad` | Valor fuera de rango en rojo y con texto para lector de pantalla |
| Métrica / variación | `components/Metric.tsx` (`Metric`, `Delta`) | Compartidos por el Inicio y el Ciclo. `sub` muestra el rango aceptado |
| Aviso de estado | `.notice.rojo / .amarillo` | Estado y motivos de una piscina, arriba del ciclo |
| Tabla de registros | `table.data`, `td.cell-bad` | Misma densidad que `.ponds`, sin fila clicable; lo fuera de rango en rojo |
| Formulario en panel | `.form-stack`, `.form-row` | Campos apilados dentro del panel lateral, en pares cuando caben |
| Registro de producción | `components/RecordFields.tsx` (`RecordFields`, `RecordForm`), `.record-form`, `.field-label`, `.field-hint`, `.field-group`, `.field-calc`, `.field-check` | Campos, unidades, ejemplos, ayudas y límites salen de `lib/registro.ts`. Etiqueta, casilla y ayuda alineadas con subgrid. Errores en rojo (no se guarda) y avisos en ámbar (se confirma) |
| Historial numerado | `app/(app)/ciclos/[id]/Historial.tsx`, `table.data.records`, `td.doc-num`, `tr.is-voided`, `.record-history` | El número abre el registro en el `Drawer` (ver, corregir, anular con motivo). Anulado: tachado y con estado "Anulado" en texto |
| Registrar costo | `components/CostForm.tsx`, `.cost-form`, `.cost-assign` + `.choice`, `.select-add`, `.add-inline`, `.check-row`, `.form-buttons` | Asignación en dos opciones (ciclo específico o todos los ciclos activos, con el aviso del prorrateo). Listas con botón "+" para agregar sin salir; papelera solo en categorías propias. En 390 px todo va en una columna |
| Árbol de costos | `table.data.cost-tree`, `.tree-name` (`style="--depth: n"`), `tr.is-group` | Sangría por nivel con `--space-5`; los agrupadores en negrita sobre `--slate-50` |
| Menú por acción | `components/AppNav.tsx`, `.app-shell`, `.sidebar`, `.side-group`, `.side-link`, `.side-count`, `.sheet-actions` | Desde 900 px: barra lateral en azul Pacífico con Registrar, Seguimiento y Administración; el contador dice cuántas piscinas no tienen registro (hoy o en la semana). En el celular: Tablero, Registrar (hoja con las acciones), Piscinas y Más |
| Registro por acción | `app/(app)/registrar`, `.filter-bar`, `.seg-switch`, `.record-ctx`, `.stage-chip`, `.bulk-common`, `table.bulk-table`, `.bulk-msgs`, `.bulk-foot` | Acción → filtros (camaronera, etapa, piscina) → Una piscina o Varias piscinas. En la tabla, fila en rojo (no se guarda) o ámbar (se confirma) con el motivo debajo. En 639 px o menos cada fila es una tarjeta |
| Registros de hoy | `.today-list`, `.today-icon`, `.meter` | Por acción: "x de N" en texto, barra en océano, "Faltan n" o "Completo" y botón Registrar solo si falta algo. Solo cuenta piscinas sembradas |
| Curva de crecimiento | `components/GrowthChart.tsx`, `figure.chart.growth-chart`, `.chart-legend`, `.series-ref` | Peso (g) frente a días de cultivo. La corrida actual en océano con puntos; la referencia punteada en gris, con su nombre en la leyenda. "Ver datos" con la tabla |
| Conexiones a bases de datos | `app/(app)/ajustes/ConnectionForm.tsx`, `.conn-form`, `.conn-host`, `.conn-actions`, `.conn-mode`, `.conn-agent` | Tipo «Directa» o «Por agente (túnel)» en dos opciones; los datos del agente van en un recuadro aparte. Lista en `table.data` con la última prueba como estado con texto (Sin probar, Correcta, Falló). Nueva o editar en el `Drawer`; «Probar conexión» y «Guardar» en el mismo formulario. La contraseña nunca se muestra: al editar va vacía y se mantiene la guardada |
| Carga | `app/(app)/loading.tsx`, `.skeleton-page`, `.sk`, `.sk-title`, `.sk-tiles`, `.sk-tile`, `.sk-table` | Esqueleto con la forma de la pantalla; el brillo se apaga con `prefers-reduced-motion`. `.spinner` queda para botones |
| Íconos de estado | `IconCheck`, `IconClose`, `IconAlert` en `components/icons.tsx` | Reemplazan ✓ y ✕ en avisos (`Flash`), pasos del ciclo y botones de quitar |
| Botones, `.btn-ghost`, `.btn-sm`, `.icon-btn`, `button.secondary` | Primario teal; uno por zona |

## 4. Patrones

- **Divulgación progresiva:** nivel 1 son los tiles de la finca y el estado; nivel 2 es la tabla de piscinas; nivel 3 es el panel lateral; nivel 4 es la página del ciclo con pestañas.
- **Orden por gravedad:** Atender ya, luego Revisar, luego Al día, y dentro de cada grupo por nombre en orden natural (P2 antes de P10).
- **Estado en la dirección:** filtros y detalle viven en `?estado=` y `?piscina=`, así que se pueden compartir y el botón Atrás funciona.
- **Totales ponderados:** el FCR de la finca es alimento total entre kg ganados totales, y el costo por libra es costo total entre libras producidas. Nunca es el promedio de las piscinas.
- **Acción rápida:** "Registrar" abre `/campo?ciclo=` con la piscina ya elegida. El parámetro se lee en el navegador, así que funciona también con la copia guardada sin señal.

## 5. Lista de control antes de publicar una pantalla

- [ ] Texto ≥ 4,5:1 y bordes de casillas ≥ 3:1 (usar los tokens; no escribir colores sueltos).
- [ ] Cifras con `tabular-nums` y unidad junto al número.
- [ ] Estados con texto, no solo color.
- [ ] Zonas táctiles ≥ 44 px en acciones principales.
- [ ] Foco visible con teclado; los diálogos atrapan el foco y se cierran con Esc.
- [ ] Probado a 375, 768, 1024 y 1440 px, sin desplazamiento horizontal de la página.
- [ ] `prefers-reduced-motion` respetado.
- [ ] Sin emojis como íconos (íconos SVG de `components/icons.tsx`).

## 6. Pantallas migradas

1. **Inicio (Tablero):** filtros por camaronera y piscina (GET, todo el tablero se recalcula), bento, Registros de hoy junto a la Curva de crecimiento (de la piscina filtrada o la que más atención pide, contra la curva propia de la empresa si se cargó en Ajustes o, si no, la mejor corrida anterior de esa piscina o de la finca), Requiere atención, Control de piscinas y panel lateral (`?ver=`), que también muestra la curva.
2. **Piscinas:** tabla `.ponds` con filtros (`?ver=cultivo|libres`), días de cultivo y una acción por fila (Registrar o Sembrar). "Nueva piscina" y "Nueva siembra" abren el panel lateral (`?nuevo=piscina|siembra`, `&piscina=` deja la piscina elegida). Si el formulario falla, el panel se vuelve a abrir con el aviso.
3. **Ciclo:** cabecera con el semáforo y acciones (Excel, Reporte, Registrar en campo), aviso con los motivos, bento de 4 tiles (biomasa, peso con curva, FCR, costo por libra) y paneles Producción, Agua (con rangos) y Dinero. Registrar y Historial usan paneles; en Historial lo fuera de rango sale en rojo.
4. **Equipo:** personas con acceso en tabla (en el celular, cada persona es una tarjeta con su rol), invitar en un panel al lado y las invitaciones pendientes aparte. Quitar y Cancelar usan el botón de peligro sin relleno (`button.danger-ghost`).
5. **Ajustes:** paneles Camaronera y Rangos de alerta del agua, con cada parámetro agrupado (mínimo y máximo juntos) y el botón Guardar al pie del panel. Panel Curva de crecimiento de referencia (`.ref-table`): cuadro para pegar día y peso desde Excel y, al lado, la curva cargada; vacío vuelve a la mejor corrida anterior (migración 0014).
6. **Registrar** (antes Campo, `/campo` redirige): una sola página `/registrar?accion=alimento|muestreos|agua|cosechas` para que funcione sin señal en todas las acciones. Alimento, Muestreos y Agua tienen carga masiva (`BulkEntry.tsx`, configuración por acción) con lo común arriba: Alimento (fecha, marca, tipo, forma, precio por kg, egreso, "Copiar de ayer"), Muestreos (fecha y área de la atarraya; peso, crecimiento y supervivencia calculados en la fila), Agua (fecha y hora; casilla fuera de rango en rojo). Cosechas, solo administración y en formulario individual.
8. **Historial** (`/historial`): todos los registros numerados de la finca con filtros por tipo, camaronera, piscina, fechas y anulados (GET). El número abre el registro en la ficha de su piscina.
7. **Costos** (solo administración): pestañas `.chips.costos-tabs` (Centros y libro, Prorrateo, Cierre y ERP) y selector de mes con su estado en la cabecera. El árbol de centros (empresa › camaronera › piscina › corrida › etapa, con las etapas ocultas salvo «Ver etapas») es una `table.data.cost-tree`, con un panel de camaroneras debajo: la sangría sale de `--depth` en `.tree-name` y los agrupadores van con fondo `--slate-50`. Formularios en el panel lateral; acciones irreversibles (cerrar mes, contabilizar) piden confirmación.
