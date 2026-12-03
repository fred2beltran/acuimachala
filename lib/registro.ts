// Formularios de producción: campos, ayudas y validación. Una sola fuente para
// Campo (teléfono, sin señal), la pestaña Registrar del ciclo y el servidor.
//
// Dos niveles de control:
// - error: el valor es imposible (fecha futura, pH 80, más animales que los sembrados). No se guarda.
// - aviso: el valor es posible pero raro para camarón blanco (L. vannamei) en Ecuador;
//   suele ser un error de tipeo. Se pide confirmar antes de guardar.
import { daysBetween, DEFAULT_RANGES, type WaterRanges } from "./kpis";

export type RecordKind = "feedings" | "water_readings" | "samplings" | "harvests";

export type FieldSpec = {
  name: string;
  label: string;
  unit?: string;
  /** Ayuda corta bajo la casilla: qué es y cómo se mide. */
  hint?: string;
  placeholder?: string;
  type?: "number" | "date" | "datetime-local" | "text";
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
};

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
      name: "kg", label: "Alimento entregado", unit: "kg", type: "number", step: "0.1", required: true, min: 0.1,
      placeholder: "Ej. 250", hint: `Total del día en la piscina, sumando todas las raciones. 1 saco = ${KG_PER_BAG} kg.`,
    },
    { name: "brand", label: "Marca o tipo", type: "text", placeholder: "Ej. 35 % proteína" },
    {
      name: "cost", label: "Costo total", unit: "USD", type: "number", step: "0.01", min: 0,
      placeholder: "Ej. 300", hint: "Lo que costó todo ese alimento, no el precio por kg. Vacío si lo carga Costos.",
    },
  ],
  water_readings: [
    { name: "taken_at", label: "Fecha y hora", type: "datetime-local", hint: "Hora real de la medición: el oxígeno cambia mucho entre la madrugada y la tarde." },
    {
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
      name: "water_exchange_pct", label: "Recambio", unit: "% del volumen", type: "number", step: "0.5", min: 0, max: 100, typical: [0, 30],
      placeholder: "Ej. 5", hint: "Porcentaje del agua de la piscina renovada ese día.",
    },
  ],
  samplings: [
    { name: "date", label: "Fecha", type: "date", required: true },
    {
      group: "Grameo (peso)",
      name: "sample_count", label: "Animales pesados", type: "number", step: "1", integer: true, min: 1, max: 5000, typical: [30, 500],
      placeholder: "Ej. 100", hint: "Cuántos camarones de la atarraya se pesaron. Lo recomendable es 100 o más.",
    },
    {
      name: "sample_weight_g", label: "Peso de esos animales", unit: "g", type: "number", step: "0.1", min: 0.1, max: 50_000,
      placeholder: "Ej. 1250", hint: "Peso total de la muestra en gramos. La app calcula el peso promedio.",
    },
    {
      name: "avg_weight_g", label: "Peso promedio", unit: "g por animal", type: "number", step: "0.01", min: 0.001, max: 60,
      placeholder: "Ej. 12,5", hint: "Llénalo solo si no escribiste la muestra arriba.",
    },
    {
      group: "Población con atarraya (opcional, cada 2 a 4 semanas)",
      name: "cast_count", label: "Lances", type: "number", step: "1", integer: true, min: 1, max: 200, typical: [6, 40],
      placeholder: "Ej. 12", hint: "Número de lances repartidos por toda la piscina (orillas y centro).",
    },
    {
      name: "cast_area_m2", label: "Área de la atarraya", unit: "m²", type: "number", step: "0.1", min: 0.5, max: 40, typical: [2, 15],
      placeholder: "Ej. 7", hint: "Área que cubre abierta: π × radio². Una de 3 m de diámetro ≈ 7 m².",
    },
    {
      name: "cast_animals", label: "Animales capturados", type: "number", step: "1", integer: true, min: 0, max: 1_000_000,
      placeholder: "Ej. 1100", hint: "Total contado en todos los lances.",
    },
    {
      name: "estimated_population", label: "Población estimada", unit: "animales", type: "number", step: "1", integer: true, min: 0,
      placeholder: "Ej. 850000", hint: "Se calcula con los lances. Escríbela solo si la estimaste por otro método.",
    },
    {
      group: "Observaciones",
      name: "mortality_count", label: "Muertos vistos", unit: "animales", type: "number", step: "1", integer: true, min: 0,
      placeholder: "Ej. 0", hint: "Camarones muertos en orillas o compuertas ese día.",
    },
    { name: "notes", label: "Notas", type: "text", placeholder: "Ej. muda, intestino lleno, manchas" },
  ],
  harvests: [
    { name: "date", label: "Fecha", type: "date", required: true },
    {
      name: "pounds", label: "Libras cosechadas", unit: "lb", type: "number", step: "0.01", required: true, min: 0.01,
      placeholder: "Ej. 12500", hint: "Peso entregado en la báscula de la empacadora o del comprador.",
    },
    {
      name: "avg_weight_g", label: "Peso promedio", unit: "g por animal", type: "number", step: "0.01", min: 0.5, max: 60, typical: [5, 40],
      placeholder: "Ej. 22", hint: "Necesario para contar animales y calcular la supervivencia final.",
    },
    {
      name: "price_per_lb", label: "Precio", unit: "USD por lb", type: "number", step: "0.01", min: 0, max: 20, typical: [0.6, 6],
      placeholder: "Ej. 2,10", hint: "Precio pagado por libra entera (con cabeza).",
    },
    { name: "buyer", label: "Comprador", type: "text", placeholder: "Ej. empacadora" },
  ],
};

/** Columnas de la migración 0010. Si aún no se ejecutó, se guarda el registro sin ellas. */
export const SAMPLING_DETAIL = ["sample_count", "sample_weight_g", "cast_count", "cast_area_m2", "cast_animals"] as const;
export const withoutDetail = (row: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(row).filter(([k]) => !(SAMPLING_DETAIL as readonly string[]).includes(k)));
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
  const count = parseNum(f.sample_count);
  const weight = parseNum(f.sample_weight_g);
  const avg = count && weight && count > 0 && weight > 0 ? weight / count : null;
  const casts = parseNum(f.cast_count);
  const area = parseNum(f.cast_area_m2);
  const caught = parseNum(f.cast_animals);
  const density = casts && area && caught != null && casts > 0 && area > 0 && caught >= 0 ? caught / (casts * area) : null;
  const population = density != null && hectares && hectares > 0 ? Math.round(density * hectares * 10_000) : null;
  return { avgWeightG: avg != null && Number.isFinite(avg) ? avg : null, densityPerM2: density, population };
}

export type BuildResult = { row?: Record<string, unknown>; error?: string; warnings: string[] };

/** Convierte lo escrito en la fila a guardar; explica qué está mal (error) o qué conviene revisar (aviso). */
export function buildRecord(kind: RecordKind, f: Record<string, string>, ctx: RecordContext = {}): BuildResult {
  const warnings: string[] = [];
  const row: Record<string, unknown> = {};
  const today = ctx.today ?? new Date().toISOString().slice(0, 10);

  for (const spec of FIELDS[kind]) {
    const raw = f[spec.name];
    if (spec.type === "text") { row[spec.name] = text(raw); continue; }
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
  if (ctx.stockingDate && day < ctx.stockingDate && daysBetween(day, ctx.stockingDate) > 1)
    return { error: "La fecha es anterior a la siembra de este ciclo.", warnings };

  const ha = ctx.hectares && ctx.hectares > 0 ? ctx.hectares : null;

  if (kind === "feedings") {
    if (row.kg == null) return { error: "Escribe los kg de alimento", warnings };
    const kg = row.kg as number;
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
    const d = samplingDerived(f, ctx.hectares);
    const typed = row.avg_weight_g as number | null;
    if (typed == null && d.avgWeightG == null)
      return { error: "Escribe el peso promedio, o los animales pesados y el peso de la muestra", warnings };
    if (d.avgWeightG != null && d.avgWeightG > 60)
      return { error: `El peso promedio calculado (${fmtN(d.avgWeightG)} g) no es posible. ¿El peso de la muestra está en gramos?`, warnings };
    if (typed != null && d.avgWeightG != null && Math.abs(typed - d.avgWeightG) / d.avgWeightG > 0.02)
      warnings.push(`El peso promedio escrito (${fmtN(typed, 2)} g) no coincide con la muestra (${fmtN(d.avgWeightG, 2)} g). Se guardará el de la muestra.`);
    const w = d.avgWeightG ?? (typed as number);
    row.avg_weight_g = Math.round(w * 1000) / 1000;

    if (row.estimated_population == null && d.population != null) row.estimated_population = d.population;
    const pop = row.estimated_population as number | null;
    const castFilled = [row.cast_count, row.cast_area_m2, row.cast_animals].filter((x) => x != null).length;
    if (castFilled > 0 && castFilled < 3) return { error: "Para estimar la población faltan datos de la atarraya: lances, área y animales capturados.", warnings };
    if (pop != null && ctx.larvaeStocked && ctx.larvaeStocked > 0) {
      const surv = (pop / ctx.larvaeStocked) * 100;
      if (surv > 105) return { error: `La población (${fmtN(pop, 0)}) es mayor que las larvas sembradas (${fmtN(ctx.larvaeStocked, 0)}). Revisa los lances o el área de la atarraya.`, warnings };
      if (surv < 25) warnings.push(`Esa población es una supervivencia de ${fmtN(surv, 0)} %. Confirma que los lances cubrieron toda la piscina.`);
    }
    if (d.densityPerM2 != null && d.densityPerM2 > 150) warnings.push(`La atarraya da ${fmtN(d.densityPerM2)} animales por m²; es muy alto. Revisa el área de la atarraya.`);

    // Crecimiento frente al muestreo anterior.
    if (ctx.lastWeightG && ctx.lastSamplingDate && day > ctx.lastSamplingDate) {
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

  if (kind === "harvests") {
    const lb = row.pounds as number | null;
    if (lb == null) return { error: "Escribe las libras cosechadas", warnings };
    if (ha && lb / ha > 15_000) warnings.push(`Son ${fmtN(lb / ha, 0)} lb por hectárea; lo habitual en Ecuador es 1.500 a 8.000 lb/ha. ¿Escribiste kilos o gramos?`);
    row.price_per_lb = (row.price_per_lb as number | null) ?? 0;
  }

  // Sin datos de detalle, no se mandan columnas vacías (así sirve aunque falte la migración 0010).
  for (const k of SAMPLING_DETAIL) if (row[k] == null) delete row[k];
  if (kind === "samplings") row.mortality_count = (row.mortality_count as number | null) ?? 0;
  return { row, warnings };
}
