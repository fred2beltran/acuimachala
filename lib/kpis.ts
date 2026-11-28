// Indicadores de un ciclo de cultivo. Funciones puras: reciben los registros
// del ciclo y devuelven los números del dashboard. Nada aquí toca la base de datos.

export const GRAMS_PER_LB = 453.592;

export type Cycle = {
  stocking_date: string; // YYYY-MM-DD
  larvae_stocked: number;
  stocking_weight_g: number;
  larvae_cost: number;
  closed_at: string | null;
};
export type Feeding = { date: string; kg: number; cost: number };
export type Sampling = { date: string; avg_weight_g: number; estimated_population: number | null };
export type Harvest = { date: string; pounds: number; price_per_lb: number };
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
};

export type CycleKpis = {
  daysOfCulture: number;
  population: number;
  survivalPct: number;
  avgWeightG: number | null;
  biomassLb: number;
  feedKg: number;
  fcr: number | null;
  weeklyGrowthG: number | null;
  harvestedLb: number;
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

export function computeCycleKpis(d: CycleData, today: string): CycleKpis {
  const { cycle } = d;
  const end = cycle.closed_at ?? today;
  const daysOfCulture = daysBetween(cycle.stocking_date, end);

  const samplings = byDate(d.samplings);
  const last = samplings.at(-1);
  const prev = samplings.at(-2);

  // Población: la última estimación de muestreo; sin estimación, la siembra.
  const lastEstimate = [...samplings].reverse().find((s) => s.estimated_population != null);
  const population = lastEstimate?.estimated_population ?? cycle.larvae_stocked;
  const survivalPct = cycle.larvae_stocked > 0 ? (population / cycle.larvae_stocked) * 100 : 0;

  const avgWeightG = last ? Number(last.avg_weight_g) : null;
  const harvestedLb = sum(d.harvests, (h) => h.pounds);
  const revenue = sum(d.harvests, (h) => h.pounds * h.price_per_lb);

  // Biomasa en pie; si el ciclo está cerrado, lo que cuenta es lo cosechado.
  const standingLb = avgWeightG != null ? (population * avgWeightG) / GRAMS_PER_LB : 0;
  const biomassLb = cycle.closed_at ? harvestedLb : standingLb;

  const feedKg = sum(d.feedings, (f) => f.kg);
  const initialKg = (cycle.larvae_stocked * Number(cycle.stocking_weight_g)) / 1000;
  const finalKg = (cycle.closed_at ? harvestedLb : standingLb) * (GRAMS_PER_LB / 1000);
  const gainedKg = finalKg - initialKg;
  const fcr = gainedKg > 0 && feedKg > 0 ? feedKg / gainedKg : null;

  const weeklyGrowthG =
    last && prev && daysBetween(prev.date, last.date) > 0
      ? ((last.avg_weight_g - prev.avg_weight_g) / daysBetween(prev.date, last.date)) * 7
      : null;

  const totalCost = Number(cycle.larvae_cost) + sum(d.feedings, (f) => f.cost) + sum(d.expenses, (e) => e.amount);
  const lbForCost = harvestedLb > 0 ? harvestedLb : standingLb;
  const costPerLb = lbForCost > 0 ? totalCost / lbForCost : null;
  const costPerHaDay = d.hectares > 0 && daysOfCulture > 0 ? totalCost / d.hectares / daysOfCulture : null;

  return {
    daysOfCulture,
    population,
    survivalPct,
    avgWeightG,
    biomassLb,
    feedKg,
    fcr,
    weeklyGrowthG,
    harvestedLb,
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
