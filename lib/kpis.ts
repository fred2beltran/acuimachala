// Indicadores de un ciclo de cultivo. Funciones puras: reciben los registros
// del ciclo y devuelven los números del dashboard. Nada aquí toca la base de datos.

export const GRAMS_PER_LB = 453.592;

export type Cycle = {
  stocking_date: string; // YYYY-MM-DD
  /** Juveniles de pre-cría: siembra de la larva en el pre-criadero (migración 0034). */
  origin_stocking_date?: string | null;
  larvae_stocked: number;
  stocking_weight_g: number;
  larvae_cost: number;
  closed_at: string | null;
};
export type Feeding = { date: string; kg: number; cost: number };
/** avg_weight_g vacío: muestreo solo de población con atarraya (migración 0032). */
export type Sampling = { date: string; avg_weight_g: number | null; estimated_population: number | null };
export type Harvest = { date: string; pounds: number; price_per_lb: number; avg_weight_g?: number | null };
export type Expense = { amount: number };
export type WaterReading = {
  taken_at: string;
  oxygen_mg_l: number | null;
  ph: number | null;
  temp_c: number | null;
  salinity_ppt: number | null;
};

export type CycleData = {
  cycle: Cycle;
  hectares: number;
  feedings: Feeding[];
  samplings: Sampling[];
  harvests: Harvest[];
  expenses: Expense[];
  /** Costos de todos los ciclos activos que el prorrateo le asignó a este ciclo (migración 0013). */
  indirectCost?: number;
  /** Juveniles de pre-cría: + costo recibido por transferencia, − costo enviado (migración 0034). */
  transferCost?: number;
  /** Todo lo cargado en el libro de costos a la corrida y sus etapas (migración 0052). Si está, es el costo total. */
  ledgerCost?: number | null;
};

export type CycleKpis = {
  daysOfCulture: number;
  /** Larvas sembradas. */
  stocked: number;
  /** Densidad de siembra (animales por m²). */
  densityPerM2: number | null;
  /** Animales en la piscina hoy (ciclo abierto) o animales cosechados (ciclo cerrado). */
  population: number;
  /**
   * De dónde sale la población:
   * - "conteo": último muestreo de población (atarraya), menos lo raleado después;
   * - "siembra": no hay conteo, se usa lo sembrado (biomasa y FCR quedan como máximo posible);
   * - "cosecha": ciclo cerrado, animales cosechados (libras ÷ peso medio).
   */
  populationSource: "conteo" | "siembra" | "cosecha";
  /** null si no hay conteo de población: sin conteo no se puede saber. */
  survivalPct: number | null;
  avgWeightG: number | null;
  biomassLb: number;
  feedKg: number;
  fcr: number | null;
  weeklyGrowthG: number | null;
  harvestedLb: number;
  /** Libras producidas por hectárea (en pie + cosechado; en ciclo cerrado, cosechado). */
  yieldLbHa: number | null;
  revenue: number;
  totalCost: number;
  costPerLb: number | null;
  costPerHaDay: number | null;
  margin: number;
};

const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((a, x) => a + Number(f(x) || 0), 0);
const byDate = <T extends { date: string }>(xs: T[]) => [...xs].sort((a, b) => a.date.localeCompare(b.date));

export function daysBetween(from: string, to: string): number {
  const a = Date.parse(from + "T00:00:00Z");
  const b = Date.parse(to + "T00:00:00Z");
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

/**
 * Indicadores del ciclo, con las fórmulas de uso común en camarón (L. vannamei):
 * - Supervivencia = animales vivos (o cosechados) ÷ larvas sembradas.
 * - Biomasa = población × peso promedio.
 * - FCR (conversión alimenticia) = kg de alimento ÷ kg de biomasa ganada (producida − sembrada).
 * - Crecimiento semanal = diferencia de peso entre los dos últimos muestreos ÷ días × 7.
 * El detalle está en docs/indicadores-produccion.md.
 */
export function computeCycleKpis(d: CycleData, today: string): CycleKpis {
  const { cycle } = d;
  const end = cycle.closed_at ?? today;
  // Juveniles de pre-cría: los días cuentan desde la siembra de la larva en el pre-criadero (migración 0034).
  const daysOfCulture = daysBetween(cycle.origin_stocking_date ?? cycle.stocking_date, end);
  const stocked = Number(cycle.larvae_stocked) || 0;

  const all = byDate(d.samplings);
  // Para el peso solo cuentan los muestreos con grameo; la población sale de cualquiera.
  const samplings = all.filter((s) => s.avg_weight_g != null && Number(s.avg_weight_g) > 0) as (Sampling & { avg_weight_g: number })[];
  const last = samplings.at(-1);
  const prev = samplings.at(-2);
  const lastEstimate = [...all].reverse().find((s) => s.estimated_population != null);

  // Peso con que se cuentan los animales de una cosecha: el de la cosecha; si no lo trae,
  // el del último muestreo hasta esa fecha (o el primero, si la cosecha fue antes de muestrear).
  const weightAt = (h: Harvest) => {
    if (Number(h.avg_weight_g) > 0) return Number(h.avg_weight_g);
    const s = [...samplings].reverse().find((x) => x.date <= h.date) ?? samplings[0];
    return s ? Number(s.avg_weight_g) : 0;
  };
  const animals = (hs: Harvest[]) => sum(hs, (h) => (weightAt(h) > 0 ? (h.pounds * GRAMS_PER_LB) / weightAt(h) : 0));
  const countable = d.harvests.length > 0 && d.harvests.every((h) => weightAt(h) > 0);

  let population: number;
  let populationSource: CycleKpis["populationSource"];
  let survivors: number | null;
  if (cycle.closed_at && countable) {
    // Ciclo cerrado: lo que salió de la piscina, en animales.
    population = animals(d.harvests);
    populationSource = "cosecha";
    survivors = population;
  } else if (lastEstimate) {
    // Último conteo menos los raleos posteriores (el conteo ya no incluye los raleos anteriores).
    const est = Number(lastEstimate.estimated_population);
    const before = animals(d.harvests.filter((h) => h.date <= lastEstimate.date));
    const after = animals(d.harvests.filter((h) => h.date > lastEstimate.date));
    population = Math.max(0, est - after);
    populationSource = "conteo";
    survivors = est + before;
  } else {
    // Sin conteo: se parte de lo sembrado. Es el máximo posible, no una estimación.
    population = Math.max(0, stocked - animals(d.harvests));
    populationSource = "siembra";
    survivors = null;
  }
  const survivalPct = survivors != null && stocked > 0 ? (survivors / stocked) * 100 : null;

  const harvestedLb = sum(d.harvests, (h) => h.pounds);
  const revenue = sum(d.harvests, (h) => h.pounds * h.price_per_lb);

  // Peso promedio: en un ciclo cerrado, el de lo cosechado (ponderado); si no, el último muestreo.
  const avgWeightG =
    cycle.closed_at && countable && population > 0
      ? (harvestedLb * GRAMS_PER_LB) / population
      : last
        ? Number(last.avg_weight_g)
        : null;

  // Biomasa en pie; si el ciclo está cerrado, lo que cuenta es lo cosechado.
  const standingLb = !cycle.closed_at && last ? (population * Number(last.avg_weight_g)) / GRAMS_PER_LB : 0;
  const biomassLb = cycle.closed_at ? harvestedLb : standingLb;

  const feedKg = sum(d.feedings, (f) => f.kg);
  const initialKg = (stocked * Number(cycle.stocking_weight_g || 0)) / 1000;
  // Producido: en un ciclo abierto, lo que está en pie más lo que ya salió en raleos.
  const producedLb = cycle.closed_at ? harvestedLb : standingLb + harvestedLb;
  const finalKg = producedLb * (GRAMS_PER_LB / 1000);
  const gainedKg = finalKg - initialKg;
  const fcr = gainedKg > 0 && feedKg > 0 ? feedKg / gainedKg : null;

  const weeklyGrowthG =
    last && prev && daysBetween(prev.date, last.date) > 0
      ? ((last.avg_weight_g - prev.avg_weight_g) / daysBetween(prev.date, last.date)) * 7
      : null;

  // El libro de costos manda (0052): incluye insumos de bodega y preparación. Sin la migración, la suma de antes.
  const totalCost = d.ledgerCost != null
    ? d.ledgerCost
    : Number(cycle.larvae_cost) + sum(d.feedings, (f) => f.cost) + sum(d.expenses, (e) => e.amount) + (d.indirectCost ?? 0) + (d.transferCost ?? 0);
  const costPerLb = producedLb > 0 ? totalCost / producedLb : null;
  const costPerHaDay = d.hectares > 0 && daysOfCulture > 0 ? totalCost / d.hectares / daysOfCulture : null;

  return {
    daysOfCulture,
    stocked,
    densityPerM2: d.hectares > 0 && stocked > 0 ? stocked / (d.hectares * 10_000) : null,
    population,
    populationSource,
    survivalPct,
    avgWeightG,
    biomassLb,
    feedKg,
    fcr,
    weeklyGrowthG,
    harvestedLb,
    yieldLbHa: d.hectares > 0 && producedLb > 0 ? producedLb / d.hectares : null,
    revenue,
    totalCost,
    costPerLb,
    costPerHaDay,
    margin: revenue - totalCost,
  };
}

// Alertas de calidad de agua ---------------------------------------------------
// Rangos de referencia aproximados; cada empresa debería poder ajustarlos.
export type WaterRanges = {
  oxygenMin: number;
  phMin: number;
  phMax: number;
  tempMin: number;
  tempMax: number;
};
export const DEFAULT_RANGES: WaterRanges = { oxygenMin: 3, phMin: 7.5, phMax: 8.5, tempMin: 26, tempMax: 32 };

export type WaterAlert = { field: "oxygen" | "ph" | "temp"; value: number; message: string };

export function waterAlerts(r: WaterReading, ranges: WaterRanges = DEFAULT_RANGES): WaterAlert[] {
  const out: WaterAlert[] = [];
  if (r.oxygen_mg_l != null && r.oxygen_mg_l < ranges.oxygenMin)
    out.push({ field: "oxygen", value: r.oxygen_mg_l, message: `Oxígeno bajo: ${r.oxygen_mg_l} mg/L (mín. ${ranges.oxygenMin})` });
  if (r.ph != null && (r.ph < ranges.phMin || r.ph > ranges.phMax))
    out.push({ field: "ph", value: r.ph, message: `pH fuera de rango: ${r.ph} (${ranges.phMin}–${ranges.phMax})` });
  if (r.temp_c != null && (r.temp_c < ranges.tempMin || r.temp_c > ranges.tempMax))
    out.push({ field: "temp", value: r.temp_c, message: `Temperatura fuera de rango: ${r.temp_c} °C (${ranges.tempMin}–${ranges.tempMax})` });
  return out;
}
