// Registro por acción: primero se elige qué registrar (Alimento, Muestreos, Agua) y después
// la camaronera, la etapa y las piscinas. La corrida es la abierta de cada piscina y la etapa
// se deduce. Aquí está la lógica sin pantalla, para probarla aparte.
import { buildRecord, KG_PER_BAG, parseNum, samplingDerived, samplingMode, type BuildResult, type RecordContext } from "./registro";
import { DEFAULT_RANGES, daysBetween } from "./kpis";
import type { Kind } from "./offline-queue";

export type Accion = "alimento" | "muestreos" | "agua" | "cosechas";
export const ACCIONES: Record<Accion, { kind: Kind; label: string; bulk: boolean; adminOnly?: boolean }> = {
  alimento: { kind: "feedings", label: "Alimento", bulk: true },
  muestreos: { kind: "samplings", label: "Muestreos", bulk: true },
  agua: { kind: "water_readings", label: "Agua", bulk: true },
  cosechas: { kind: "harvests", label: "Cosechas", bulk: false, adminOnly: true },
};
export const parseAccion = (s: string | null | undefined): Accion => (s && s in ACCIONES ? (s as Accion) : "agua");
/** Alimento: solo con descargo de bodega (productos y stock del ERP, con su diario). El resto, en Registrar. */
export const FEED_HREF = "/bodega/descargo/nuevo";
export const accionHref = (a: Accion, cycleId?: string) =>
  a === "alimento" ? FEED_HREF : `/registrar?accion=${a}${cycleId ? `&ciclo=${cycleId}` : ""}`;

/** Etapa actual de la corrida (centros .10, .30 y .40 de Costos). */
export type Stage = "10" | "30" | "40";
export const STAGE_LABEL: Record<Stage, string> = { "10": "10 · Preparación", "30": "30 · Engorde", "40": "40 · Cosecha" };
/** Antes de la siembra, preparación; con alguna cosecha (raleo), cosecha; si no, engorde. */
export function stageOf(stockingDate: string, today: string, hasHarvest: boolean): Stage {
  if (today < stockingDate) return "10";
  return hasHarvest ? "40" : "30";
}

/** Fecha de hoy (YYYY-MM-DD) en una zona horaria; por defecto, Ecuador continental. */
export function dayIn(date: Date = new Date(), timeZone = "America/Guayaquil"): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}
export const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

export type FeedDay = { date: string; kg: number; bags?: number | null; rations?: number | null };
/** Alimento de ayer y promedio diario de los 7 días anteriores a `day` (los días sin registro no cuentan). */
export function feedRef(feeds: FeedDay[], day: string) {
  const byDay = new Map<string, FeedDay>();
  for (const f of feeds) {
    const prev = byDay.get(f.date);
    byDay.set(f.date, prev ? { date: f.date, kg: prev.kg + f.kg, bags: (prev.bags ?? 0) + (f.bags ?? 0) || null, rations: prev.rations ?? f.rations } : { ...f });
  }
  const yesterday = byDay.get(addDays(day, -1)) ?? null;
  const week = [...byDay.values()].filter((f) => f.date < day && f.date >= addDays(day, -7));
  const avg7 = week.length ? week.reduce((s, f) => s + f.kg, 0) / week.length : null;
  return { yesterday, avg7 };
}

/** Piscinas con corrida abierta que aún no tienen registro de cada acción (para los contadores del menú). */
export function pendingCounts(
  cycles: { id: string; stocking_date: string }[],
  done: { feedToday: Iterable<string>; waterToday: Iterable<string>; sampledWeek: Iterable<string> },
  today: string,
): Partial<Record<Accion, number>> {
  const stocked = cycles.filter((c) => c.stocking_date <= today);
  const miss = (ids: Iterable<string>) => { const s = new Set(ids); return stocked.filter((c) => !s.has(c.id)).length; };
  return { alimento: miss(done.feedToday), agua: miss(done.waterToday), muestreos: miss(done.sampledWeek) };
}

// ---------- Carga masiva de alimento ----------

/** Casillas de cada fila de la tabla. El resto (fecha, marca, tipo, forma, precio) es común a todas. */
export const FEED_ROW_FIELDS = ["bags", "kg", "rations"] as const;
export type FeedCommon = { date: string; brand?: string; feed_type?: string; method?: string; price_kg?: string; warehouse_doc?: string };
export type BulkStatus = "vacio" | "listo" | "aviso" | "error";
export type BulkCheck = { status: BulkStatus; result?: BuildResult; error?: string; warnings: string[] };

const filled = (v: string | undefined) => v != null && v.trim() !== "";

/** Valida una fila con las mismas reglas que el registro individual. Una fila sin sacos ni kg no se guarda. */
export function checkFeedLine(values: Record<string, string>, common: FeedCommon, ctx: RecordContext, avg7: number | null = null): BulkCheck {
  if (!filled(values.bags) && !filled(values.kg)) {
    if (filled(values.rations)) return { status: "error", error: "Faltan los sacos o los kg", warnings: [] };
    return { status: "vacio", warnings: [] };
  }
  const f: Record<string, string> = { ...values, date: common.date };
  for (const k of ["brand", "feed_type", "method", "warehouse_doc"] as const) if (filled(common[k])) f[k] = common[k]!.trim();
  // Costo de la fila = kg × precio por kg común.
  const price = parseNum(common.price_kg);
  if (price != null && !Number.isNaN(price) && price > 0) {
    const kg = parseNum(values.kg) ?? (parseNum(values.bags) ?? NaN) * KG_PER_BAG;
    if (Number.isFinite(kg) && kg > 0) f.cost = (Math.round(kg * price * 100) / 100).toFixed(2);
  }
  const result = buildRecord("feedings", f, ctx);
  if (!result.error) {
    const drop = feedDropWarning(Number(result.row?.kg), avg7);
    if (drop) result.warnings.push(drop);
  }
  return verdict(result);
}

/** Aviso extra de la carga masiva: alimento muy distinto del promedio de los últimos 7 días. */
export function feedDropWarning(kg: number, avg7: number | null): string | null {
  if (avg7 == null || avg7 <= 0) return null;
  const change = (kg - avg7) / avg7;
  if (change <= -0.4) return `Es ${Math.round(-change * 100)} % menos que su promedio de 7 días (${Math.round(avg7)} kg).`;
  if (change >= 0.6) return `Es ${Math.round(change * 100)} % más que su promedio de 7 días (${Math.round(avg7)} kg).`;
  return null;
}

export function bulkTotals(rows: { check: BulkCheck }[]) {
  let count = 0, kg = 0, bags = 0, cost = 0;
  for (const { check } of rows) {
    const row = check.result?.row;
    if (!row || check.status === "error" || check.status === "vacio") continue;
    count++;
    kg += Number(row.kg) || 0;
    bags += Number(row.bags) || 0;
    cost += Number(row.cost) || 0;
  }
  return { count, kg, bags, cost };
}

const verdict = (result: BuildResult): BulkCheck =>
  result.error
    ? { status: "error", error: result.error, warnings: result.warnings, result }
    : { status: result.warnings.length ? "aviso" : "listo", warnings: result.warnings, result };

// ---------- Carga masiva de muestreos ----------

/** Casillas por piscina: grameo (peso total y cantidad, o peso promedio) y atarraya (lances y capturados). */
export const SAMPLING_ROW_FIELDS = ["sample_weight_g", "sample_count", "avg_weight_g", "cast_count", "cast_animals"] as const;
/**
 * Lo común: fecha, qué se registra (grameo, población o ambos), forma de entrada del peso
 * y área de la atarraya (suele ser la misma red para todas las piscinas).
 */
export type SamplingCommon = { date: string; cast_area_m2?: string; registra?: string; forma_peso?: string };

/** Casillas por piscina que se usan con lo elegido arriba. */
export function samplingRowFields(common: Pick<SamplingCommon, "registra" | "forma_peso">): string[] {
  const m = samplingMode(common);
  return [
    ...(m.weight && m.form !== "promedio" ? ["sample_weight_g", "sample_count"] : []),
    ...(m.weight && m.form !== "total" ? ["avg_weight_g"] : []),
    ...(m.pop ? ["cast_count", "cast_animals"] : []),
  ];
}

export function checkSamplingLine(values: Record<string, string>, common: SamplingCommon, ctx: RecordContext): BulkCheck {
  if (!samplingRowFields(common).some((k) => filled(values[k]))) return { status: "vacio", warnings: [] };
  const m = samplingMode(common);
  const f: Record<string, string> = { ...values, date: common.date };
  if (common.registra) f.registra = common.registra;
  if (common.forma_peso) f.forma_peso = common.forma_peso;
  if (m.pop && (filled(values.cast_count) || filled(values.cast_animals) || !m.legacy)) {
    if (!filled(common.cast_area_m2)) return { status: "error", error: "Escribe arriba el área de la atarraya para estimar la población", warnings: [] };
    f.cast_area_m2 = common.cast_area_m2!;
  }
  if (m.legacy && (!filled(values.sample_count) || !filled(values.sample_weight_g)))
    return { status: "error", error: "Faltan los animales pesados o el peso de la muestra", warnings: [] };
  return verdict(buildRecord("samplings", f, ctx));
}

/** Peso promedio, crecimiento semanal frente al muestreo anterior y población estimada, para mostrar en la fila. */
export function samplingPreview(values: Record<string, string>, common: SamplingCommon, ctx: RecordContext) {
  const m = samplingMode(common);
  const f = { ...values, cast_area_m2: common.cast_area_m2 ?? "", registra: common.registra ?? "", forma_peso: common.forma_peso ?? "" };
  const d = samplingDerived(f, ctx.hectares);
  const typed = m.weight && m.form !== "total" ? parseNum(values.avg_weight_g) : null;
  const w = d.avgWeightG ?? (typed != null && typed > 0 ? typed : null);
  let perWeek: number | null = null;
  if (w != null && ctx.lastWeightG && ctx.lastSamplingDate && common.date > ctx.lastSamplingDate) {
    perWeek = ((w - ctx.lastWeightG) / daysBetween(ctx.lastSamplingDate, common.date)) * 7;
  }
  const survival = d.population != null && ctx.larvaeStocked ? (d.population / ctx.larvaeStocked) * 100 : null;
  return { avgWeightG: d.avgWeightG, perWeek, population: d.population, survival };
}

// ---------- Carga masiva de agua ----------

export const WATER_ROW_FIELDS = ["oxygen_mg_l", "ph", "temp_c", "salinity_ppt", "secchi_cm"] as const;
/** Lo común: fecha y hora de la ronda de medición. */
export type WaterCommon = { taken_at: string };

/** Casillas fuera del rango de Ajustes (para pintarlas). */
export function waterOutOfRange(values: Record<string, string>, ranges = DEFAULT_RANGES): Set<string> {
  const out = new Set<string>();
  const n = (k: string) => { const v = parseNum(values[k]); return v == null || Number.isNaN(v) ? null : v; };
  const o = n("oxygen_mg_l"), ph = n("ph"), t = n("temp_c");
  if (o != null && o < ranges.oxygenMin) out.add("oxygen_mg_l");
  if (ph != null && (ph < ranges.phMin || ph > ranges.phMax)) out.add("ph");
  if (t != null && (t < ranges.tempMin || t > ranges.tempMax)) out.add("temp_c");
  return out;
}

export function checkWaterLine(values: Record<string, string>, common: WaterCommon, ctx: RecordContext): BulkCheck {
  if (!WATER_ROW_FIELDS.some((k) => filled(values[k]))) return { status: "vacio", warnings: [] };
  if (!filled(common.taken_at)) return { status: "error", error: "Falta la fecha y hora de la medición", warnings: [] };
  const result = buildRecord("water_readings", { ...values, taken_at: common.taken_at }, ctx);
  if (!result.error) {
    const r = ctx.ranges ?? DEFAULT_RANGES;
    const out = waterOutOfRange(values, r);
    if (out.has("ph")) result.warnings.push(`pH fuera del rango (${r.phMin} a ${r.phMax}).`);
    if (out.has("temp_c")) result.warnings.push(`Temperatura fuera del rango (${r.tempMin} a ${r.tempMax} °C).`);
  }
  return verdict(result);
}

/** Resumen de las cosechas de una corrida para Registrar › Cosechas. */
export type HarvestSummary = {
  /** La cosecha final vigente (registrada o en el teléfono por enviar); con ella no se registra otra cosecha. */
  final: { doc_number: number | null; date: string; pounds: number; pending: boolean } | null;
  raleos: number;
  raleoPounds: number;
};
type HarvestLike = { doc_number?: number | null; date: string; harvest_type: string | null; pounds: number };
/**
 * Junta las cosechas guardadas con las que esperan en el teléfono. Una cosecha sin tipo (anterior a 0048)
 * no cuenta como final. Los pendientes rechazados por la base no cuentan: el usuario los revisa y borra.
 */
export function harvestSummary(saved: HarvestLike[] = [], pending: { row: Record<string, unknown>; error?: string }[] = []): HarvestSummary {
  const all = [
    ...saved.map((h) => ({ ...h, pending: false })),
    ...pending.filter((p) => !p.error).map((p) => ({
      doc_number: null, date: String(p.row.date ?? ""), harvest_type: (p.row.harvest_type as string | null) ?? null, pounds: Number(p.row.pounds) || 0, pending: true,
    })),
  ];
  const f = all.find((h) => h.harvest_type === "final");
  const raleos = all.filter((h) => h.harvest_type === "raleo");
  return {
    final: f ? { doc_number: f.doc_number ?? null, date: f.date, pounds: f.pounds, pending: f.pending } : null,
    raleos: raleos.length,
    raleoPounds: raleos.reduce((s, h) => s + h.pounds, 0),
  };
}
