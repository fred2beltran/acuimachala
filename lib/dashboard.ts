// Cálculos del Inicio (vista de gerencia). Funciones puras, sin base de datos.
import { daysBetween, type CycleKpis } from "./kpis";
import type { Signal } from "./pond-status";

/** Días sin alimento registrado a partir de los cuales se avisa. */
export const FEED_MAX_DAYS = 2;
/** Caída del alimento del último día frente al promedio de los 7 anteriores (fracción). */
export const FEED_DROP = 0.4;
/** Puntos de supervivencia perdidos entre los dos últimos muestreos para alerta crítica. */
export const SURVIVAL_DROP_PTS = 10;

type Feeding = { date: string; kg: number };
type Sampling = { date: string; estimated_population: number | null };

/** Kg por día de los últimos `days` días hasta `today` (incluido), con ceros donde no hubo registro. */
export function feedByDay(feedings: Feeding[], today: string, days: number): { x: string; y: number }[] {
  const byDay = new Map<string, number>();
  for (const f of feedings) byDay.set(f.date, (byDay.get(f.date) ?? 0) + Number(f.kg || 0));
  const end = Date.parse(today + "T00:00:00Z");
  return Array.from({ length: days }, (_, i) => {
    const x = new Date(end - (days - 1 - i) * 86_400_000).toISOString().slice(0, 10);
    return { x, y: byDay.get(x) ?? 0 };
  });
}

/** Avisos de alimentación: días sin registro o caída fuerte del consumo (posible falta de apetito). */
export function feedSignals(feedings: Feeding[], stockingDate: string, today: string): Signal[] {
  const age = daysBetween(stockingDate, today);
  if (age <= FEED_MAX_DAYS) return [];
  const dates = [...new Set(feedings.map((f) => f.date))].sort();
  const last = dates.at(-1);
  if (!last) return [{ level: "amarillo", reason: "Sin registros de alimento" }];
  const gap = daysBetween(last, today);
  if (gap > FEED_MAX_DAYS) return [{ level: "amarillo", reason: `Sin registro de alimento hace ${gap} días` }];
  // Último día con registro frente al promedio de los 7 días anteriores con registro.
  const series = feedByDay(feedings, last, 8);
  const prev = series.slice(0, 7).filter((d) => d.y > 0);
  if (prev.length < 3) return [];
  const avg = prev.reduce((a, d) => a + d.y, 0) / prev.length;
  const lastKg = series[7].y;
  if (avg > 0 && lastKg < avg * (1 - FEED_DROP)) {
    return [{ level: "amarillo", reason: `Alimento bajó ${Math.round((1 - lastKg / avg) * 100)} % frente al promedio de 7 días` }];
  }
  return [];
}

/** Aviso crítico si la supervivencia estimada cayó mucho entre los dos últimos muestreos con población. */
export function survivalSignals(samplings: Sampling[], larvaeStocked: number): Signal[] {
  if (!(larvaeStocked > 0)) return [];
  const withPop = samplings.filter((s) => s.estimated_population != null).sort((a, b) => a.date.localeCompare(b.date));
  if (withPop.length < 2) return [];
  const pct = (s: Sampling) => (Number(s.estimated_population) / larvaeStocked) * 100;
  const drop = pct(withPop.at(-2)!) - pct(withPop.at(-1)!);
  return drop >= SURVIVAL_DROP_PTS ? [{ level: "rojo", reason: `Supervivencia cayó ${Math.round(drop)} puntos en el último muestreo` }] : [];
}

/**
 * Totales de la finca, ponderados (no promedio simple de piscinas):
 * FCR y costo por libra por lo producido; supervivencia por larvas sembradas,
 * solo con las piscinas que tienen conteo de población; libras por hectárea por el área.
 */
export function farmTotals(rows: { k: CycleKpis; hectares: number }[]) {
  let biomassLb = 0, feedKg = 0, gainKg = 0, cost = 0, producedLb = 0, ha = 0, survivors = 0, stocked = 0, yieldLb = 0, yieldHa = 0;
  for (const { k, hectares } of rows) {
    biomassLb += k.biomassLb;
    if (k.yieldLbHa != null && hectares > 0) {
      yieldLb += k.yieldLbHa * hectares;
      yieldHa += hectares;
    }
    feedKg += k.feedKg;
    if (k.fcr != null && k.fcr > 0) gainKg += k.feedKg / k.fcr;
    cost += k.totalCost;
    if (k.costPerLb != null && k.costPerLb > 0) producedLb += k.totalCost / k.costPerLb;
    ha += hectares;
    if (k.survivalPct != null && k.stocked > 0) {
      survivors += (k.survivalPct / 100) * k.stocked;
      stocked += k.stocked;
    }
  }
  return {
    biomassLb, feedKg, cost, ha, gainKg, survivors, stockedCounted: stocked,
    fcr: gainKg > 0 ? feedKg / gainKg : null,
    costPerLb: producedLb > 0 ? cost / producedLb : null,
    survivalPct: stocked > 0 ? (survivors / stocked) * 100 : null,
    /** Libras por hectárea (en pie + cosechado), ponderado por el área de cada piscina. */
    lbHa: yieldHa > 0 ? yieldLb / yieldHa : null,
    lbHaArea: yieldHa,
  };
}

/** Variación porcentual entre dos totales (null si no hay base). */
export const pctChange = (now: number, before: number) => (before > 0 ? ((now - before) / before) * 100 : null);
