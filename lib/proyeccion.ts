// Talla y proyección de cosecha de una piscina. Funciones puras, sin base de datos.
import { addDays } from "./acciones";
import { daysBetween, GRAMS_PER_LB } from "./kpis";

/** Peso objetivo de cosecha si la empresa no cargó el suyo (Ajustes, migración 0045). */
export const DEFAULT_HARVEST_TARGET_G = 20;
export const HARVEST_TARGET_MIN_G = 1;
export const HARVEST_TARGET_MAX_G = 60;

/** Talla: camarones enteros por libra con el peso promedio (null sin peso). */
export function countPerLb(avgWeightG: number | null): number | null {
  return avgWeightG != null && avgWeightG > 0 ? GRAMS_PER_LB / avgWeightG : null;
}

/** Peso objetivo válido o el de por defecto. */
export function harvestTarget(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= HARVEST_TARGET_MIN_G && n <= HARVEST_TARGET_MAX_G ? n : DEFAULT_HARVEST_TARGET_G;
}

export type Projection =
  /** Ya llegó al peso objetivo. */
  | { kind: "lista"; targetG: number }
  /** Fecha estimada en que llega, con el crecimiento semanal actual. */
  | { kind: "fecha"; targetG: number; date: string; daysLeft: number }
  /** Sin datos para estimar: falta peso, crecimiento o el camarón no está creciendo. */
  | { kind: "sin-datos"; targetG: number; reason: string };

/**
 * Proyección de cosecha: desde el último muestreo con peso, cuántos días faltan para llegar al
 * peso objetivo con el crecimiento semanal actual. Se cuenta desde el muestreo (no desde hoy),
 * así un muestreo viejo no mueve la fecha; `daysLeft` sí se cuenta desde hoy.
 */
export function harvestProjection(input: {
  avgWeightG: number | null;
  weeklyGrowthG: number | null;
  lastSamplingDate: string | null;
  targetG: number;
  today: string;
}): Projection {
  const { avgWeightG: w, weeklyGrowthG: g, lastSamplingDate: from, targetG, today } = input;
  if (w == null || !(w > 0) || !from) return { kind: "sin-datos", targetG, reason: "Falta un muestreo con peso" };
  if (w >= targetG) return { kind: "lista", targetG };
  if (g == null) return { kind: "sin-datos", targetG, reason: "Hacen falta dos muestreos con peso" };
  if (!(g > 0)) return { kind: "sin-datos", targetG, reason: "El peso no subió en el último muestreo" };
  const days = Math.ceil(((targetG - w) / g) * 7);
  const date = addDays(from, days);
  return { kind: "fecha", targetG, date, daysLeft: Math.max(0, daysBetween(today, date)) };
}
