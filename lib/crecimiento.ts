// Curva de crecimiento (peso frente a días de cultivo), curva de referencia y avance de
// los registros del día. Funciones puras, sin base de datos.
import { addDays } from "./acciones";
import { daysBetween } from "./kpis";

/** Un punto de la curva: día de cultivo y peso promedio en gramos. */
export type GrowthPoint = { d: number; w: number };
export type Run = { cycleId: string; pondId: string; pond: string; stocking: string; closedAt?: string | null; samplings: { date: string; avg_weight_g: number }[] };
export type Reference = { cycleId: string; pond: string; stocking: string; samePond: boolean; points: GrowthPoint[]; gPerDay: number };

/** Muestreos como puntos por día de cultivo (si hay dos el mismo día, vale el último leído). */
export function growthPoints(stocking: string, samplings: { date: string; avg_weight_g: number }[]): GrowthPoint[] {
  const byDay = new Map<number, number>();
  for (const s of samplings) {
    const w = Number(s.avg_weight_g);
    if (!(w > 0)) continue;
    if (s.date < stocking) continue;
    const d = daysBetween(stocking, s.date);
    byDay.set(d, w);
  }
  return [...byDay].map(([d, w]) => ({ d, w })).sort((a, b) => a.d - b.d);
}

/** Mínimo de muestreos para que una corrida sirva de referencia. */
export const REF_MIN_POINTS = 3;

/**
 * Mejor corrida anterior: la de más gramos por día al último muestreo, primero de la
 * misma piscina y, si no tiene, de toda la finca.
 */
export function bestReference(runs: Run[], pondId: string): Reference | null {
  const scored = runs
    .map((r) => {
      const points = growthPoints(r.stocking, r.samplings);
      const last = points.at(-1);
      return { r, points, gPerDay: last && last.d > 0 ? last.w / last.d : 0 };
    })
    .filter((x) => x.points.length >= REF_MIN_POINTS && x.gPerDay > 0);
  const pick = (list: typeof scored) => list.reduce<(typeof scored)[number] | null>((best, x) => (!best || x.gPerDay > best.gPerDay ? x : best), null);
  const same = pick(scored.filter((x) => x.r.pondId === pondId));
  const best = same ?? pick(scored);
  if (!best) return null;
  return { cycleId: best.r.cycleId, pond: best.r.pond, stocking: best.r.stocking, samePond: !!same, points: best.points, gPerDay: best.gPerDay };
}

/** Peso de la referencia en un día (interpolado entre muestreos; null fuera de su rango). */
export function weightAt(points: GrowthPoint[], d: number): number | null {
  if (!points.length || d < points[0].d || d > points.at(-1)!.d) return null;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (d <= b.d) return b.d === a.d ? b.w : a.w + ((b.w - a.w) * (d - a.d)) / (b.d - a.d);
  }
  return points[0].w;
}

/** Diferencia del último muestreo frente a la referencia el mismo día de cultivo (g y %). */
export function vsReference(current: GrowthPoint[], ref: GrowthPoint[]): { d: number; diffG: number; diffPct: number } | null {
  const last = current.at(-1);
  if (!last) return null;
  const r = weightAt(ref, last.d);
  if (r == null || r <= 0) return null;
  return { d: last.d, diffG: last.w - r, diffPct: ((last.w - r) / r) * 100 };
}

export type TodayFlags = { stocking: string; fedToday: boolean; waterToday: boolean; sampledWeek: boolean };
export type TodayProgress = { total: number; alimento: number; agua: number; muestreos: number };

/** Cuántas piscinas sembradas ya tienen alimento y agua de hoy y muestreo de la semana. */
export function todayProgress(rows: TodayFlags[], today: string): TodayProgress {
  const live = rows.filter((r) => r.stocking <= today);
  return {
    total: live.length,
    alimento: live.filter((r) => r.fedToday).length,
    agua: live.filter((r) => r.waterToday).length,
    muestreos: live.filter((r) => r.sampledWeek).length,
  };
}

/** Primer día de la "semana" de muestreos (los últimos 7 días, hoy incluido). */
export const weekStart = (today: string) => addDays(today, -6);
