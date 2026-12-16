// Formularios de producción: campos, ayudas y validación. Una sola fuente para
// Campo (teléfono, sin señal), la pestaña Registrar del ciclo y el servidor.
//
// Dos niveles de control:
// - error: el valor es imposible (fecha futura, pH 80, más animales que los sembrados). No se guarda.
// - aviso: el valor es posible pero raro para camarón blanco (L. vannamei) en Ecuador;
//   suele ser un error de tipeo. Se pide confirmar antes de guardar.
import { daysBetween, DEFAULT_RANGES, type WaterRanges } from "./kpis";

export type RecordKind = "feedings" | "water_readings" | "samplings" | "harvests" | "expenses";

/** Prefijo del número de documento de cada tipo de registro (numeración correlativa por empresa). */
export const DOC_PREFIX: Record<RecordKind, string> = { feedings: "ALI", water_readings: "AGU", samplings: "MUE", harvests: "COS", expenses: "GAS" };
export const RECORD_LABEL: Record<RecordKind, string> = { feedings: "Alimentación", water_readings: "Calidad de agua", samplings: "Muestreo", harvests: "Cosecha", expenses: "Costo" };
/** ALI-000123 (histórico/global) o PL-ALI-000123 (nuevo por conexión); sin número (anterior a 0011), vacío. */
export const docLabel = (kind: RecordKind, n: number | null | undefined, prefix?: string | null) => {
  if (n == null) return "";
  const base = `${DOC_PREFIX[kind]}-${String(n).padStart(6, "0")}`;
  if (kind === "samplings" || kind === "water_readings") return base;
  const pre = (prefix ?? "").trim().toUpperCase();
  return pre ? `${pre}-${base}` : base;
};

/** Etapas de la corrida en Costos (centros .10 a .90, migración 0009). */
export const COST_STAGES: [string, string][] = [
  ["", "Automática"], ["10", "10 · Preparación"], ["20", "20 · Siembra"], ["30", "30 · Engorde"],
  ["40", "40 · Cosecha"], ["50", "50 · Cierre de corrida"], ["90", "90 · Ajustes autorizados"],
];
/** Categorías de los costos registrados antes de la migración 0013 (código guardado → texto). */
export const LEGACY_CATEGORIES: Record<string, string> = { energia: "Energía", insumos: "Insumos", mano_obra: "Mano de obra", combustible: "Combustible", otros: "Otros" };
export const categoryLabel = (c: string | null | undefined) => (c ? LEGACY_CATEGORIES[c] ?? c : "");

/** Categorías base de costos (migración 0013) y su elemento de costo. Cada empresa puede agregar las suyas. */
export const BASE_COST_CATEGORIES: [string, string][] = [
  ["Aditivos", "INSUM"], ["Aireador", "ENERG"], ["Alimento", "ALIM"], ["Bombeo", "COMB"], ["Diesel", "COMB"],
  ["Labor", "MO"], ["Larva", "LARVA"], ["Mantenimiento", "MANT"], ["Materiales varios", "INSUM"], ["Otro", "IND"],
  ["Trabajador", "MO"], ["Transporte", "IND"], ["Utilidades", "ENERG"],
];
/** Elementos de costo que puede tomar una categoría propia (código del libro de Costos). */
export const COST_ELEMENT_OPTIONS: [string, string][] = [
  ["INSUM", "Insumos (probióticos, cal, químicos)"], ["ALIM", "Alimento balanceado"], ["LARVA", "Larva"],
  ["ENERG", "Energía"], ["COMB", "Combustible y bombeo"], ["MO", "Mano de obra"], ["MANT", "Mantenimiento"],
  ["PREP", "Preparación de piscina"], ["COSECHA", "Cosecha"], ["DEPR", "Depreciación"], ["IND", "Otros indirectos"],
];
export const PAYMENT_METHODS: [string, string][] = [
  ["", "Elegir…"], ["efectivo", "Efectivo"], ["transferencia", "Transferencia"], ["cheque", "Cheque"], ["tarjeta", "Tarjeta"], ["credito", "Crédito (por pagar)"],
];

export type FieldSpec = {
  name: string;
  label: string;
  unit?: string;
  /** Ayuda corta bajo la casilla: qué es y cómo se mide. */
  hint?: string;
  placeholder?: string;
  type?: "number" | "date" | "datetime-local" | "text" | "select" | "checkbox";
  /** Opciones de una lista (valor, texto). */
  options?: [string, string][];
  /** Ocupa dos columnas (notas). */
  wide?: boolean;
  step?: string;
  integer?: boolean;
  required?: boolean;
  /** Límites imposibles de superar (error). */
  min?: number;
  max?: number;
  /** Rango habitual (fuera de él, aviso). */
  typical?: [number, number];
  /** Subtítulo de grupo que se muestra antes del campo. */
  group?: string;
  /** Análisis de laboratorio del agua: se ocultan si Ajustes › Registro de agua lo indica (migración 0031). */
  lab?: boolean;
  /** Selector de la pantalla que no se guarda (qué se registra, forma de entrada). */
  virtual?: boolean;
  /** Solo se muestra y se guarda si se cumple (según lo elegido en los selectores). */
  when?: (f: Record<string, string>) => boolean;
};

// ---------- Muestreo: qué se registra y cómo se escribe el peso ----------

export const SAMPLING_WHAT: [string, string][] = [["grameo", "Grameo (peso)"], ["poblacion", "Población con atarraya"], ["ambos", "Grameo y población"]];
export const WEIGHT_INPUT: [string, string][] = [["total", "Peso total y cantidad de animales"], ["promedio", "Peso promedio"]];
export type SamplingMode = { weight: boolean; pop: boolean; form: "total" | "promedio" | null; legacy: boolean };

/**
 * Lo elegido en el muestreo. Sin selector (registros o pantallas anteriores), se admite todo
 * como antes: peso obligatorio, atarraya opcional, peso por muestra o promedio.
 */
export function samplingMode(f: Record<string, string | undefined>): SamplingMode {
  const r = f.registra;
  const legacy = r !== "grameo" && r !== "poblacion" && r !== "ambos";
  const form = f.forma_peso === "total" || f.forma_peso === "promedio" ? f.forma_peso : null;
  return { weight: legacy || r !== "poblacion", pop: legacy || r !== "grameo", form, legacy };
}

/** Selectores que corresponden a un muestreo ya guardado (para corregirlo). */
export function samplingChoice(row: Record<string, unknown> | undefined | null): { registra: string; forma_peso: string } {
  if (!row) return { registra: "grameo", forma_peso: "total" };
  const weight = row.avg_weight_g != null;
  const pop = row.estimated_population != null || row.cast_count != null;
  return {
    registra: weight && pop ? "ambos" : pop ? "poblacion" : "grameo",
    forma_peso: row.sample_count != null || row.sample_weight_g != null ? "total" : weight ? "promedio" : "total",
  };
}

const onWeight = (f: Record<string, string>) => samplingMode(f).weight;
const onTotal = (f: Record<string, string>) => { const m = samplingMode(f); return m.weight && m.form !== "promedio"; };
const onAverage = (f: Record<string, string>) => { const m = samplingMode(f); return m.weight && m.form !== "total"; };
const onPop = (f: Record<string, string>) => samplingMode(f).pop;

/** Datos del ciclo que ayudan a validar: lo que se sabe antes de escribir el registro. */
export type RecordContext = {
  today?: string; // YYYY-MM-DD
  stockingDate?: string;
  larvaeStocked?: number;
  hectares?: number;
  lastWeightG?: number | null;
  lastSamplingDate?: string | null;
  ranges?: WaterRanges;
};

/** Kilos por saco de balanceado (presentación habitual en Ecuador). */
export const KG_PER_BAG = 25;

export const FIELDS: Record<RecordKind, FieldSpec[]> = {
  feedings: [
    { name: "date", label: "Fecha", type: "date", required: true },
    {
      name: "bags", label: "Sacos", unit: `de ${KG_PER_BAG} kg`, type: "number", step: "0.5", min: 0.5, max: 2000,
      placeholder: "Ej. 10", hint: "Si escribes los sacos, la app calcula los kg.",
    },
    {
      name: "kg", label: "Alimento entregado", unit: "kg", type: "number", step: "0.1", min: 0.1,
      placeholder: "Ej. 250", hint: "Total del día en la piscina, sumando todas las raciones.",
    },
    {
      name: "rations", label: "Raciones", unit: "en el día", type: "number", step: "1", integer: true, min: 1, max: 24, typical: [1, 8],
      placeholder: "Ej. 2", hint: "Veces que se alimentó ese día.",
    },
    {
      name: "method", label: "Forma de alimentar", type: "select",
      options: [["", "Elegir…"], ["voleo", "Al voleo"], ["bandejas", "Bandejas / comederos"], ["automatico", "Alimentador automático"], ["mixto", "Mixto"]],
    },
    {
      group: "Producto y costo",
      name: "brand", label: "Marca", type: "text", placeholder: "Ej. Nicovita, Skretting",
    },
    { name: "feed_type", label: "Tipo o etapa", type: "text", placeholder: "Ej. engorde 2,0 mm", hint: "Iniciador, crecimiento, engorde, calibre del pellet." },
    {
      name: "protein_pct", label: "Proteína", unit: "%", type: "number", step: "0.5", min: 10, max: 60, typical: [20, 45],
      placeholder: "Ej. 35", hint: "Lo dice la etiqueta del saco.",
    },
    {
      name: "cost", label: "Costo total", unit: "USD", type: "number", step: "0.01", min: 0,
      placeholder: "Ej. 300", hint: "Lo que costó todo ese alimento, no el precio por kg. Vacío si lo carga Costos.",
    },
    { name: "warehouse_doc", label: "Egreso de bodega", type: "text", placeholder: "Ej. EB-1045", hint: "Número del egreso o guía del ERP, para cruzar con el inventario." },
    { name: "notes", label: "Notas", type: "text", wide: true, placeholder: "Ej. sobró alimento en bandejas, no comió en la tarde" },
  ],
  water_readings: [
    { name: "taken_at", label: "Fecha y hora", type: "datetime-local", required: true, hint: "Hora real de la medición: el oxígeno cambia mucho entre la madrugada y la tarde." },
    {
      group: "Parámetros diarios",
      name: "oxygen_mg_l", label: "Oxígeno disuelto", unit: "mg/L", type: "number", step: "0.1", min: 0, max: 25, typical: [2, 14],
      placeholder: "Ej. 4,5", hint: "Lo normal es 4 a 8. Mídelo al amanecer, cuando está más bajo.",
    },
    {
      name: "ph", label: "pH", type: "number", step: "0.1", min: 3, max: 12, typical: [6.5, 9.5],
      placeholder: "Ej. 7,9", hint: "Lo normal es 7,5 a 8,5. Sin unidad.",
    },
    {
      name: "temp_c", label: "Temperatura", unit: "°C", type: "number", step: "0.1", min: 10, max: 42, typical: [20, 35],
      placeholder: "Ej. 28,5", hint: "Lo normal es 26 a 32 °C.",
    },
    {
      name: "salinity_ppt", label: "Salinidad", unit: "ppt (‰)", type: "number", step: "0.1", min: 0, max: 70, typical: [0.5, 45],
      placeholder: "Ej. 15", hint: "Partes por mil (g/L). En el golfo suele estar entre 5 y 35.",
    },
    {
      name: "secchi_cm", label: "Transparencia (Secchi)", unit: "cm", type: "number", step: "1", min: 0, max: 300, typical: [20, 60],
      placeholder: "Ej. 35", hint: "Lo normal es 30 a 45 cm. Menos de 25: mucho plancton; más de 60: agua muy clara.",
    },
    {
      name: "water_exchange_pct", label: "Recambio", unit: "% del volumen", type: "number", step: "0.5", min: 0, max: 100, typical: [0, 30],
      placeholder: "Ej. 5", hint: "Porcentaje del agua de la piscina renovada ese día.",
    },
    {
      group: "Laboratorio (opcional)", lab: true,
      name: "ammonia_mg_l", label: "Amonio total", unit: "mg/L", type: "number", step: "0.01", min: 0, max: 50, typical: [0, 2],
      placeholder: "Ej. 0,3", hint: "Ideal menos de 1 mg/L.",
    },
    {
      name: "nitrite_mg_l", lab: true, label: "Nitrito", unit: "mg/L", type: "number", step: "0.01", min: 0, max: 50, typical: [0, 1],
      placeholder: "Ej. 0,1", hint: "Ideal menos de 0,5 mg/L (en agua salobre tolera algo más).",
    },
    {
      name: "alkalinity_mg_l", lab: true, label: "Alcalinidad", unit: "mg/L CaCO₃", type: "number", step: "1", min: 0, max: 1000, typical: [60, 250],
      placeholder: "Ej. 120", hint: "Lo recomendable es 100 a 150 mg/L.",
    },
    { name: "notes", label: "Notas", type: "text", wide: true, placeholder: "Ej. agua verde intensa, aireadores encendidos a las 3:00" },
  ],
  samplings: [
    { name: "date", label: "Fecha", type: "date", required: true },
    {
      name: "registra", label: "¿Qué vas a registrar?", type: "select", virtual: true, options: SAMPLING_WHAT,
      hint: "El grameo se hace cada semana; la población con atarraya, cada 2 a 4 semanas. Si haces los dos el mismo día, elige ambos.",
    },
    {
      group: "Grameo (peso)",
      name: "forma_peso", label: "Forma de entrada", type: "select", virtual: true, options: WEIGHT_INPUT, when: onWeight,
      hint: "Con el peso total y la cantidad, la app calcula el peso promedio.",
    },
    {
      name: "sample_weight_g", label: "Peso total", unit: "gramos", type: "number", step: "0.1", min: 0.1, max: 50_000, when: onTotal,
      placeholder: "Ej. 1250", hint: "Lo que pesaron juntos los animales de la muestra.",
    },
    {
      name: "sample_count", label: "Cantidad de animales", type: "number", step: "1", integer: true, min: 1, max: 5000, typical: [30, 500], when: onTotal,
      placeholder: "Ej. 100", hint: "Cuántos camarones se pesaron. Lo recomendable es 100 o más.",
    },
    {
      name: "avg_weight_g", label: "Peso promedio", unit: "g por animal", type: "number", step: "0.01", min: 0.001, max: 60, when: onAverage,
      placeholder: "Ej. 12,5", hint: "Peso de un camarón, en gramos.",
    },
    {
      group: "Población con atarraya",
      name: "cast_count", label: "Lances", type: "number", step: "1", integer: true, min: 1, max: 200, typical: [6, 40], when: onPop,
      placeholder: "Ej. 12", hint: "Número de lances repartidos por toda la piscina (orillas y centro).",
    },
    {
      name: "cast_area_m2", label: "Área de la atarraya", unit: "m²", type: "number", step: "0.1", min: 0.5, max: 40, typical: [2, 15], when: onPop,
      placeholder: "Ej. 7", hint: "Área que cubre abierta: π × radio². Una de 3 m de diámetro ≈ 7 m².",
    },
    {
      name: "cast_animals", label: "Animales capturados", type: "number", step: "1", integer: true, min: 0, max: 1_000_000, when: onPop,
      placeholder: "Ej. 1100", hint: "Total contado en todos los lances.",
    },
    {
      name: "estimated_population", label: "Población estimada", unit: "animales", type: "number", step: "1", integer: true, min: 0, when: onPop,
      placeholder: "Ej. 850000", hint: "Se calcula con los lances. Escríbela solo si la estimaste por otro método.",
    },
    {
      group: "Estado de los animales",
      name: "molting_pct", label: "En muda", when: onWeight, unit: "% de la muestra", type: "number", step: "1", min: 0, max: 100, typical: [0, 40],
      placeholder: "Ej. 10", hint: "Camarones blandos o mudando. Con muda alta, el peso puede bajar un poco.",
    },
    {
      name: "full_gut_pct", label: "Intestino lleno", when: onWeight, unit: "% de la muestra", type: "number", step: "1", min: 0, max: 100,
      placeholder: "Ej. 80", hint: "Indica si están comiendo bien. Menos de 50 % es señal de alerta.",
    },
    {
      name: "mortality_count", label: "Muertos vistos", unit: "animales", type: "number", step: "1", integer: true, min: 0,
      placeholder: "Ej. 0", hint: "Camarones muertos en orillas o compuertas ese día.",
    },
    { name: "notes", label: "Notas", type: "text", wide: true, placeholder: "Ej. manchas blancas, branquias oscuras, hepatopáncreas pálido" },
  ],
  harvests: [
    { name: "date", label: "Fecha", type: "date", required: true },
    {
      name: "harvest_type", label: "Tipo de cosecha", type: "select", required: true,
      options: [["", "Elegir…"], ["raleo", "Raleo (parcial)"], ["final", "Cosecha final"]],
      hint: "Un raleo deja animales en la piscina y se lleva su parte del costo; la final vacía la piscina y se lleva todo lo que queda.",
    },
    {
      name: "pounds", label: "Libras pescadas", unit: "lb", type: "number", step: "0.01", required: true, min: 0.01,
      placeholder: "Ej. 12500", hint: "Las de la guía de remisión (lo que sale de la piscina). La merma de la empacadora se descarga al liquidar.",
    },
    {
      name: "avg_weight_g", label: "Peso promedio", unit: "g por animal", type: "number", step: "0.01", min: 0.5, max: 60, typical: [5, 40],
      placeholder: "Ej. 22", hint: "Con la población da la biomasa del raleo y la supervivencia final.",
    },
    {
      name: "population_est", label: "Población antes del raleo", unit: "animales", type: "number", step: "1", integer: true, min: 1,
      when: (f) => f.harvest_type === "raleo",
      placeholder: "Ej. 1150000", hint: "Vacía: sale del último muestreo de población menos lo cosechado después.",
    },
    {
      name: "presentation", label: "Presentación", type: "select", required: true,
      options: [["", "Elegir…"], ["entero", "Entero (con cabeza)"], ["cola", "Cola (sin cabeza)"]],
      hint: "Entero va a 1.1.07.01.001 y cola a 1.1.07.01.002 (Cuentas contables).",
    },
    {
      name: "price_per_lb", label: "Precio estimado", unit: "USD por lb", type: "number", step: "0.01", min: 0, max: 20, typical: [0.6, 6],
      placeholder: "Ej. 2,10", hint: "Solo para los indicadores de ventas y margen. El valor contable sale del costo de la corrida.",
    },
    { name: "buyer", label: "Empacadora", type: "text", placeholder: "Ej. empacadora" },
    { name: "remission_guide", label: "Guía de remisión", type: "text", placeholder: "Ej. 001-002-000004567", hint: "Para cruzar con la liquidación de la empacadora." },
    { name: "emergency", label: "Cosecha de emergencia", type: "checkbox", hint: "Por enfermedad o mortalidad. La administración revisa si hay mortalidad anormal." },
    { name: "notes", label: "Notas", type: "text", wide: true, placeholder: "Ej. 3 % de basura, flácido bajo" },
  ],
  expenses: [
    { name: "date", label: "Fecha del costo", type: "date", required: true },
    { name: "category", label: "Categoría", type: "text", required: true },
    {
      name: "phase_code", label: "Etapa de la corrida", type: "select", options: COST_STAGES,
      hint: "Centro de costos donde se carga. Automática: Preparación si es antes de la siembra; si no, Engorde.",
    },
    {
      name: "amount", label: "Monto", unit: "USD", type: "number", step: "0.01", required: true, min: 0.01,
      placeholder: "Ej. 180,00", hint: "Total pagado, con IVA si no se recupera.",
    },
    { name: "quantity", label: "Cantidad", type: "number", step: "0.001", min: 0, placeholder: "Ej. 20", hint: "Opcional: para ver el precio unitario." },
    { name: "unit", label: "Unidad", type: "text", placeholder: "Ej. sacos, galones, kWh, jornales" },
    { name: "supplier", label: "Proveedor", type: "text" },
    { name: "payment_method", label: "Forma de pago", type: "select", options: PAYMENT_METHODS },
    { name: "invoice_number", label: "N° de factura", type: "text", placeholder: "Ej. 001-001-000012345", hint: "Opcional. Viaja al ERP como documento." },
    { name: "recurring", label: "¿Recurrente?", type: "checkbox", hint: "Se repite cada mes (sueldos, luz, arriendo). Se puede copiar al mes siguiente." },
    { name: "note", label: "Descripción", type: "text", wide: true, placeholder: "Ej: Compra de materiales para el estanque" },
  ],
};

/** Columnas de la migración 0010. */
export const SAMPLING_DETAIL = ["sample_count", "sample_weight_g", "cast_count", "cast_area_m2", "cast_animals"] as const;
/** Columnas que agregan las migraciones 0010 y 0011. Si aún no se ejecutan, se guarda el registro sin ellas. */
export const NEW_COLUMNS = [
  ...SAMPLING_DETAIL, "molting_pct", "full_gut_pct",
  "bags", "feed_type", "protein_pct", "rations", "method", "warehouse_doc",
  "secchi_cm", "ammonia_mg_l", "nitrite_mg_l", "alkalinity_mg_l",
  "harvest_type", "presentation", "remission_guide", "population_est", "emergency",
  "supplier", "invoice_number", "quantity", "unit", "phase_code",
  "category_id", "supplier_id", "payment_method", "recurring", "farm_id",
] as const;
const BASE_NOTES: Partial<Record<RecordKind, boolean>> = { samplings: true }; // samplings.notes existe desde 0001
export const withoutDetail = (row: Record<string, unknown>, kind?: RecordKind) =>
  Object.fromEntries(
    Object.entries(row).filter(([k]) => !(NEW_COLUMNS as readonly string[]).includes(k) && !(k === "notes" && kind && !BASE_NOTES[kind])),
  );
/** La base aún exige peso en el muestreo: falta la migración 0032 (población sin grameo). */
export const needsSamplingMigration = (e: { code?: string; message?: string } | null | undefined) =>
  !!e && e.code === "23502" && /avg_weight_g/.test(e.message ?? "");
export const SAMPLING_MIGRATION_MSG = "Para guardar población sin grameo falta ejecutar la migración 0032 en Supabase. Avisa al administrador.";
/** Error de Supabase por columna que no existe (migración pendiente). */
export const isMissingColumn = (e: { code?: string; message?: string } | null | undefined) =>
  !!e && (e.code === "42703" || e.code === "PGRST204" || /column .* (does not exist|could not find)|could not find the .* column/i.test(e.message ?? ""));

const text = (v: string | undefined) => (v == null || v.trim() === "" ? null : v.trim());
/** Número escrito con coma o punto decimal; quita separadores de miles con espacio. */
export const parseNum = (v: string | undefined) => {
  const t = text(v);
  if (t == null) return null;
  const n = Number(t.replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : NaN;
};
const fmtN = (n: number, d = 1) => n.toLocaleString("es-EC", { maximumFractionDigits: d });

/** Valores calculados por la app a partir de la muestra (para mostrarlos mientras se escribe). */
export function samplingDerived(f: Record<string, string>, hectares?: number) {
  const m = samplingMode(f);
  const total = m.weight && m.form !== "promedio";
  const count = total ? parseNum(f.sample_count) : null;
  const weight = total ? parseNum(f.sample_weight_g) : null;
  const avg = count && weight && count > 0 && weight > 0 ? weight / count : null;
  const casts = m.pop ? parseNum(f.cast_count) : null;
  const area = m.pop ? parseNum(f.cast_area_m2) : null;
  const caught = m.pop ? parseNum(f.cast_animals) : null;
  const density = casts && area && caught != null && casts > 0 && area > 0 && caught >= 0 ? caught / (casts * area) : null;
  const population = density != null && hectares && hectares > 0 ? Math.round(density * hectares * 10_000) : null;
  return { avgWeightG: avg != null && Number.isFinite(avg) ? avg : null, densityPerM2: density, population };
}

export type BuildResult = { row?: Record<string, unknown>; error?: string; warnings: string[] };

/** Convierte lo escrito en la fila a guardar; explica qué está mal (error) o qué conviene revisar (aviso). */
export function buildRecord(kind: RecordKind, f: Record<string, string>, ctx: RecordContext = {}, opts: { update?: boolean } = {}): BuildResult {
  const warnings: string[] = [];
  const row: Record<string, unknown> = {};
  const today = ctx.today ?? new Date().toISOString().slice(0, 10);

  for (const spec of FIELDS[kind]) {
    if (spec.virtual) continue;
    // Campo oculto por lo elegido arriba: no se guarda aunque tenga algo escrito.
    if (spec.when && !spec.when(f)) { row[spec.name] = null; continue; }
    const raw = f[spec.name];
    if (spec.type === "text") { row[spec.name] = text(raw); continue; }
    if (spec.type === "checkbox") { row[spec.name] = raw === "on" || raw === "true" || raw === "1"; continue; }
    if (spec.type === "select") {
      const v = text(raw);
      if (v != null && spec.options && !spec.options.some(([o]) => o === v)) return { error: `${spec.label}: opción no válida.`, warnings };
      if (v == null && spec.required) return { error: `Elige ${spec.label.toLowerCase()}`, warnings };
      row[spec.name] = v;
      continue;
    }
    if (spec.type === "date" || spec.type === "datetime-local") { row[spec.name] = text(raw); continue; }
    const v = parseNum(raw);
    if (v != null && Number.isNaN(v)) return { error: `${spec.label}: valor no válido. Escribe solo números.`, warnings };
    if (v != null) {
      const unit = spec.unit ? ` ${spec.unit}` : "";
      if (spec.integer && !Number.isInteger(v)) return { error: `${spec.label}: debe ser un número entero.`, warnings };
      if (spec.min != null && v < spec.min) return { error: `${spec.label}: no puede ser menor que ${fmtN(spec.min, 3)}${unit}.`, warnings };
      if (spec.max != null && v > spec.max) return { error: `${spec.label}: ${fmtN(v)}${unit} no es posible (máximo ${fmtN(spec.max)}). Revisa el número.`, warnings };
      if (spec.typical && (v < spec.typical[0] || v > spec.typical[1]))
        warnings.push(`${spec.label} de ${fmtN(v, 2)}${unit} es poco común (lo habitual: ${fmtN(spec.typical[0])} a ${fmtN(spec.typical[1])}).`);
    }
    row[spec.name] = v;
  }

  // Fechas: ni futuras ni antes de la siembra.
  const dateField = kind === "water_readings" ? "taken_at" : "date";
  const dateVal = row[dateField] as string | null;
  if (kind === "water_readings") {
    const at = dateVal ? new Date(dateVal) : new Date();
    if (Number.isNaN(at.getTime())) return { error: "Fecha y hora no válida.", warnings };
    row.taken_at = at.toISOString();
  } else if (!dateVal) return { error: "Falta la fecha", warnings };
  const day = kind === "water_readings" ? String(row.taken_at).slice(0, 10) : String(dateVal);
  // Un día de margen por la diferencia de hora entre el teléfono y el servidor.
  if (daysBetween(today, day) > 1) return { error: "La fecha está en el futuro. Revisa el día.", warnings };
  // Los gastos pueden ser de la preparación, antes de sembrar.
  if (kind !== "expenses" && ctx.stockingDate && day < ctx.stockingDate && daysBetween(day, ctx.stockingDate) > 1)
    return { error: "La fecha es anterior a la siembra de este ciclo.", warnings };

  const ha = ctx.hectares && ctx.hectares > 0 ? ctx.hectares : null;

  if (kind === "feedings") {
    const bags = row.bags as number | null;
    if (row.kg == null && bags != null) row.kg = Math.round(bags * KG_PER_BAG * 100) / 100;
    if (row.kg == null) return { error: "Escribe los kg de alimento (o los sacos)", warnings };
    const kg = row.kg as number;
    if (bags != null && Math.abs(bags * KG_PER_BAG - kg) / kg > 0.05)
      warnings.push(`${fmtN(bags)} sacos de ${KG_PER_BAG} kg son ${fmtN(bags * KG_PER_BAG)} kg, pero escribiste ${fmtN(kg)} kg. ¿Los sacos son de otro peso?`);
    if (ha) {
      const perHa = kg / ha;
      if (perHa > 600) return { error: `${fmtN(kg)} kg en ${fmtN(ha, 2)} ha son ${fmtN(perHa, 0)} kg/ha en un día: no es posible. ¿Escribiste libras o gramos?`, warnings };
      if (perHa > 150) warnings.push(`Son ${fmtN(perHa, 0)} kg por hectárea en un día; lo habitual es 5 a 120 kg/ha.`);
    }
    row.cost = (row.cost as number | null) ?? 0;
    const cost = row.cost as number;
    if (cost > 0 && kg > 0) {
      const perKg = cost / kg;
      if (perKg < 0.4 || perKg > 3.5)
        warnings.push(`El costo sale a USD ${fmtN(perKg, 2)} por kg; el balanceado suele costar USD 0,8 a 2,0 por kg. ¿Escribiste el precio por kg en vez del total?`);
    }
  }

  if (kind === "water_readings") {
    if (["oxygen_mg_l", "ph", "temp_c", "salinity_ppt", "water_exchange_pct"].every((k) => row[k] == null))
      return { error: "Escribe al menos una medida", warnings };
    const r = ctx.ranges ?? DEFAULT_RANGES;
    const o = row.oxygen_mg_l as number | null;
    if (o != null && o < r.oxygenMin) warnings.push(`Oxígeno de ${fmtN(o)} mg/L está bajo el mínimo (${r.oxygenMin}). Se guardará y la piscina quedará en alerta.`);
  }

  if (kind === "samplings") {
    const m = samplingMode(f);
    const d = samplingDerived(f, ctx.hectares);
    const typed = row.avg_weight_g as number | null;
    let w: number | null = null;
    if (m.weight) {
      const hasCount = row.sample_count != null, hasWeight = row.sample_weight_g != null;
      if (m.form === "total" && !(hasCount && hasWeight))
        return { error: hasCount ? "Falta el peso total de los animales" : hasWeight ? "Falta la cantidad de animales pesados" : "Escribe el peso total y la cantidad de animales", warnings };
      if (m.form === "promedio" && typed == null) return { error: "Escribe el peso promedio", warnings };
      if (m.form == null && typed == null && d.avgWeightG == null)
        return { error: "Escribe el peso promedio, o los animales pesados y el peso de la muestra", warnings };
      if (d.avgWeightG != null && d.avgWeightG > 60)
        return { error: `El peso promedio calculado (${fmtN(d.avgWeightG)} g) no es posible. ¿El peso total está en gramos?`, warnings };
      if (typed != null && d.avgWeightG != null && Math.abs(typed - d.avgWeightG) / d.avgWeightG > 0.02)
        warnings.push(`El peso promedio escrito (${fmtN(typed, 2)} g) no coincide con la muestra (${fmtN(d.avgWeightG, 2)} g). Se guardará el de la muestra.`);
      w = d.avgWeightG ?? typed;
      row.avg_weight_g = w == null ? null : Math.round(w * 1000) / 1000;
    } else row.avg_weight_g = null;

    if (row.estimated_population == null && d.population != null) row.estimated_population = d.population;
    const pop = row.estimated_population as number | null;
    const castFilled = [row.cast_count, row.cast_area_m2, row.cast_animals].filter((x) => x != null).length;
    if (castFilled > 0 && castFilled < 3) return { error: "Para estimar la población faltan datos de la atarraya: lances, área y animales capturados.", warnings };
    if (m.pop && !m.legacy && pop == null)
      return { error: castFilled === 3 && !ctx.hectares ? "La piscina no tiene hectáreas: escribe la población estimada." : "Escribe los lances, el área de la atarraya y los animales capturados", warnings };
    if (pop != null && ctx.larvaeStocked && ctx.larvaeStocked > 0) {
      const surv = (pop / ctx.larvaeStocked) * 100;
      if (surv > 105) return { error: `La población (${fmtN(pop, 0)}) es mayor que las larvas sembradas (${fmtN(ctx.larvaeStocked, 0)}). Revisa los lances o el área de la atarraya.`, warnings };
      if (surv < 25) warnings.push(`Esa población es una supervivencia de ${fmtN(surv, 0)} %. Confirma que los lances cubrieron toda la piscina.`);
    }
    if (d.densityPerM2 != null && d.densityPerM2 > 150) warnings.push(`La atarraya da ${fmtN(d.densityPerM2)} animales por m²; es muy alto. Revisa el área de la atarraya.`);

    // Crecimiento frente al muestreo anterior.
    if (w == null) { /* solo población: no hay peso que comparar */ }
    else if (ctx.lastWeightG && ctx.lastSamplingDate && day > ctx.lastSamplingDate) {
      const days = daysBetween(ctx.lastSamplingDate, day);
      const perWeek = ((w - ctx.lastWeightG) / days) * 7;
      if (w < ctx.lastWeightG * 0.9)
        warnings.push(`El peso bajó frente al muestreo anterior (${fmtN(ctx.lastWeightG, 2)} g). Puede pasar en muda, pero revisa la muestra.`);
      else if (perWeek > 4)
        warnings.push(`Sería un crecimiento de ${fmtN(perWeek, 1)} g por semana; lo habitual es 0,8 a 3 g. ¿El peso está en gramos?`);
    } else if (!ctx.lastWeightG && ctx.stockingDate) {
      const age = daysBetween(ctx.stockingDate, day);
      if (age > 0 && w > age * 0.45 + 2) warnings.push(`${fmtN(w, 2)} g a los ${age} días de la siembra es mucho. ¿El peso está en gramos por animal?`);
    }
  }

  if (kind === "expenses") {
    if (row.category == null) return { error: "Elige la categoría", warnings };
    if (row.amount == null) return { error: "Escribe el monto", warnings };
    const qty = row.quantity as number | null;
    if (qty != null && qty > 0 && !row.unit) warnings.push("Escribiste una cantidad sin unidad (sacos, galones, kWh…).");
  }

  if (kind === "harvests") {
    const lb = row.pounds as number | null;
    if (lb == null) return { error: "Escribe las libras cosechadas", warnings };
    if (!row.harvest_type) return { error: "Elige el tipo de cosecha: raleo o final", warnings };
    if (!row.presentation) return { error: "Elige la presentación: entero o cola", warnings };
    const pop = row.population_est as number | null;
    if (row.harvest_type === "raleo" && pop != null && ctx.larvaeStocked && pop > ctx.larvaeStocked * 1.05)
      return { error: `La población (${fmtN(pop, 0)}) es mayor que las larvas sembradas (${fmtN(ctx.larvaeStocked, 0)}).`, warnings };
    const w = row.avg_weight_g as number | null;
    if (row.harvest_type === "raleo" && pop != null && w != null && w > 0) {
      const bio = (pop * w) / 453.59237;
      if (lb >= bio) return { error: `Las ${fmtN(lb, 0)} lb igualan o pasan la biomasa estimada (${fmtN(bio, 0)} lb). Revisa la población o registra la cosecha final.`, warnings };
      if (lb / bio > 0.6) warnings.push(`El raleo saca el ${fmtN((lb / bio) * 100, 0)} % de la biomasa. ¿No es la cosecha final?`);
    }
    if (ha && lb / ha > 15_000) warnings.push(`Son ${fmtN(lb / ha, 0)} lb por hectárea; lo habitual en Ecuador es 1.500 a 8.000 lb/ha. ¿Escribiste kilos o gramos?`);
    row.price_per_lb = (row.price_per_lb as number | null) ?? 0;
  }

  // Al crear, no se mandan columnas nuevas vacías (así sirve aunque falten las migraciones 0010 y 0011).
  // Al editar sí: un campo borrado debe quedar vacío.
  if (!opts.update) for (const k of NEW_COLUMNS) if (row[k] == null || row[k] === false) delete row[k];
  if (!opts.update && row.notes == null && kind !== "samplings") delete row.notes;
  if (kind === "samplings") row.mortality_count = (row.mortality_count as number | null) ?? 0;
  return { row, warnings };
}
