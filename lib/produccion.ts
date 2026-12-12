// Producción: lo cosechado y los índices de control de cada corrida, de cada camaronera y del total.
// Funciones puras: reciben los datos ya leídos (lib/data.ts) y los indicadores de la corrida (lib/kpis.ts).
// Las fórmulas son las de uso común en camarón (L. vannamei); la explicación de cada una está en
// lib/indicadores.ts (botón «+»).

import { GRAMS_PER_LB, type CycleData, type CycleKpis } from "./kpis";

/** Una cosecha con lo que trae desde 0011 (tipo y presentación) y 0048 (costo). */
export type CosechaProd = {
  date: string;
  pounds: number;
  harvest_type?: string | null;
  presentation?: string | null;
  avg_weight_g?: number | null;
  /** Costo valorado de la cosecha (migración 0048). Vacío en cosechas históricas o sin valorar. */
  cost?: number | null;
};

export type CorridaProd = {
  closed: boolean;
  days: number;
  hectares: number;
  stocked: number;
  densityPerM2: number | null;
  survivalPct: number | null;
  /** Peso promedio: el de lo cosechado con la corrida cerrada; si no, el del último muestreo. */
  avgWeightG: number | null;
  /** Abierta: entre los dos últimos muestreos. Cerrada: promedio de toda la corrida (peso final − peso de siembra). */
  weeklyGrowthG: number | null;
  feedKg: number;
  /** Kg de camarón ganados (lo que usa el FCR); null si no se puede saber. */
  gainKg: number | null;
  fcr: number | null;
  biomassLb: number;
  harvestedLb: number;
  lbEntero: number;
  lbCola: number;
  lbRaleo: number;
  lbFinal: number;
  raleos: number;
  finales: number;
  /** Abierta: en pie + cosechado. Cerrada: cosechado. */
  producedLb: number;
  lbHa: number | null;
  lbHaDia: number | null;
  totalCost: number;
  costPerLb: number | null;
};

const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((a, x) => a + (Number(f(x)) || 0), 0);
const div = (a: number, b: number) => (b > 0 && Number.isFinite(a) ? a / b : null);
const pct = (x: number | null) => (x == null ? null : x * 100);

/** Libras por presentación y por tipo de cosecha. Sin presentación cuenta como entero; sin tipo, como raleo. */
export function librasPorTipo(hs: CosechaProd[]) {
  const lb = (h: CosechaProd) => Number(h.pounds) || 0;
  const cola = hs.filter((h) => h.presentation === "cola");
  const final = hs.filter((h) => h.harvest_type === "final");
  return {
    total: sum(hs, lb),
    entero: sum(hs, lb) - sum(cola, lb),
    cola: sum(cola, lb),
    final: sum(final, lb),
    raleo: sum(hs, lb) - sum(final, lb),
    finales: final.length,
    raleos: hs.length - final.length,
  };
}

/** Índices de una corrida (sembrada) a partir de sus datos y de computeCycleKpis. */
export function corridaProd(d: CycleData, k: CycleKpis, harvests: CosechaProd[]): CorridaProd {
  const closed = !!d.cycle.closed_at;
  const t = librasPorTipo(harvests);
  const producedLb = closed ? k.harvestedLb : k.biomassLb + k.harvestedLb;
  const days = k.daysOfCulture;
  const stockW = Number(d.cycle.stocking_weight_g) || 0;
  const weeklyGrowthG = closed
    ? (k.avgWeightG != null && days > 0 ? ((k.avgWeightG - stockW) / days) * 7 : null)
    : k.weeklyGrowthG;
  const lbHa = d.hectares > 0 && producedLb > 0 ? producedLb / d.hectares : null;
  return {
    closed,
    days,
    hectares: d.hectares,
    stocked: k.stocked,
    densityPerM2: k.densityPerM2,
    survivalPct: k.survivalPct,
    avgWeightG: k.avgWeightG,
    weeklyGrowthG,
    feedKg: k.feedKg,
    gainKg: k.fcr != null && k.fcr > 0 ? k.feedKg / k.fcr : null,
    fcr: k.fcr,
    biomassLb: k.biomassLb,
    harvestedLb: k.harvestedLb,
    lbEntero: t.entero,
    lbCola: t.cola,
    lbRaleo: t.raleo,
    lbFinal: t.final,
    raleos: t.raleos,
    finales: t.finales,
    producedLb,
    lbHa,
    lbHaDia: lbHa != null && days > 0 ? lbHa / days : null,
    totalCost: k.totalCost,
    costPerLb: k.costPerLb,
  };
}

export type ProdTotales = {
  corridas: number;
  hectares: number;
  stocked: number;
  densityPerM2: number | null;
  days: number | null;
  survivalPct: number | null;
  avgWeightG: number | null;
  weeklyGrowthG: number | null;
  feedKg: number;
  fcr: number | null;
  harvestedLb: number;
  lbEntero: number;
  lbCola: number;
  lbRaleo: number;
  lbFinal: number;
  producedLb: number;
  lbHa: number | null;
  lbHaDia: number | null;
  totalCost: number;
  costPerLb: number | null;
};

/**
 * Suma de varias corridas, ponderando como se hace en el sector (no promedio de promedios):
 * - Supervivencia = sobrevivientes ÷ sembrados (solo corridas con conteo o cerradas con peso).
 * - FCR = kg de alimento ÷ kg ganados (solo corridas con FCR).
 * - Peso y crecimiento: ponderados por las libras producidas de cada corrida.
 * - Lb/ha = libras ÷ hectáreas; lb/ha/día = libras ÷ (hectáreas × días de cada corrida).
 * - Costo por libra = costo ÷ libras producidas.
 */
export function sumarCorridas(rows: CorridaProd[]): ProdTotales {
  const counted = rows.filter((r) => r.survivalPct != null && r.stocked > 0);
  const withFcr = rows.filter((r) => r.gainKg != null && r.gainKg > 0);
  const withW = rows.filter((r) => r.avgWeightG != null && r.producedLb > 0);
  const withG = rows.filter((r) => r.weeklyGrowthG != null && r.producedLb > 0);
  const withLb = rows.filter((r) => r.hectares > 0 && r.producedLb > 0);
  const withCost = rows.filter((r) => r.producedLb > 0);
  const ha = sum(rows, (r) => r.hectares);
  const stocked = sum(rows, (r) => r.stocked);
  const lb = sum(withLb, (r) => r.producedLb);
  return {
    corridas: rows.length,
    hectares: ha,
    stocked,
    densityPerM2: div(stocked, sum(rows.filter((r) => r.stocked > 0), (r) => r.hectares) * 10_000),
    days: rows.length ? sum(rows, (r) => r.days) / rows.length : null,
    survivalPct: pct(div(sum(counted, (r) => (r.survivalPct! / 100) * r.stocked), sum(counted, (r) => r.stocked))),
    avgWeightG: div(sum(withW, (r) => r.avgWeightG! * r.producedLb), sum(withW, (r) => r.producedLb)),
    weeklyGrowthG: div(sum(withG, (r) => r.weeklyGrowthG! * r.producedLb), sum(withG, (r) => r.producedLb)),
    feedKg: sum(rows, (r) => r.feedKg),
    fcr: div(sum(withFcr, (r) => r.feedKg), sum(withFcr, (r) => r.gainKg!)),
    harvestedLb: sum(rows, (r) => r.harvestedLb),
    lbEntero: sum(rows, (r) => r.lbEntero),
    lbCola: sum(rows, (r) => r.lbCola),
    lbRaleo: sum(rows, (r) => r.lbRaleo),
    lbFinal: sum(rows, (r) => r.lbFinal),
    producedLb: sum(rows, (r) => r.producedLb),
    lbHa: div(lb, sum(withLb, (r) => r.hectares)),
    lbHaDia: div(lb, sum(withLb, (r) => r.hectares * r.days)),
    totalCost: sum(rows, (r) => r.totalCost),
    costPerLb: div(sum(withCost, (r) => r.totalCost), sum(withCost, (r) => r.producedLb)),
  };
}

export type ResumenCosechas = ReturnType<typeof resumenCosechas>;

/**
 * Lo cosechado en un período: libras por presentación y tipo, peso promedio y talla
 * (ponderados por libras, solo cosechas con peso) y el costo de las cosechas valoradas.
 */
export function resumenCosechas(hs: CosechaProd[]) {
  const t = librasPorTipo(hs);
  const weighed = hs.filter((h) => Number(h.avg_weight_g) > 0 && Number(h.pounds) > 0);
  const wLb = sum(weighed, (h) => h.pounds);
  // Peso promedio de lo cosechado = gramos totales ÷ animales (cada cosecha con su peso).
  const animals = sum(weighed, (h) => (h.pounds * GRAMS_PER_LB) / Number(h.avg_weight_g));
  const avgWeightG = animals > 0 ? (wLb * GRAMS_PER_LB) / animals : null;
  const valued = hs.filter((h) => h.cost != null && Number(h.pounds) > 0);
  const cost = sum(valued, (h) => Number(h.cost));
  const valuedLb = sum(valued, (h) => h.pounds);
  return {
    ...t,
    cosechas: hs.length,
    avgWeightG,
    /** Camarones enteros por libra. */
    talla: avgWeightG ? GRAMS_PER_LB / avgWeightG : null,
    cost,
    valuedLb,
    costPerLb: div(cost, valuedLb),
  };
}
