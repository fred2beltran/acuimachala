// Series para los gráficos de un ciclo. Funciones puras, ordenadas por fecha.
import { DEFAULT_RANGES, type WaterRanges } from "./kpis";

export type Point = { x: string; y: number };

/** Kg de alimento por día (suma los registros del mismo día). */
export function dailyFeed(feedings: { date: string; kg: number }[]): Point[] {
  const byDay = new Map<string, number>();
  for (const f of feedings) byDay.set(f.date, (byDay.get(f.date) ?? 0) + Number(f.kg || 0));
  return [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([x, y]) => ({ x, y }));
}

/** Peso promedio (g) en cada muestreo. */
export function weightSeries(samplings: { date: string; avg_weight_g: number | null }[]): Point[] {
  return samplings
    .filter((s) => s.avg_weight_g != null && Number(s.avg_weight_g) > 0)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((s) => ({ x: s.date, y: Number(s.avg_weight_g) }));
}

/** Una variable de agua en el tiempo, sin lecturas vacías. */
export function waterSeries(
  readings: { taken_at: string; oxygen_mg_l: number | null; ph: number | null; temp_c: number | null }[],
  field: "oxygen_mg_l" | "ph" | "temp_c",
): Point[] {
  return readings
    .filter((r) => r[field] != null)
    .sort((a, b) => a.taken_at.localeCompare(b.taken_at))
    .map((r) => ({ x: r.taken_at.slice(0, 10), y: Number(r[field]) }));
}

/** Rangos de una empresa (columnas de companies), con valores por defecto si faltan. */
export function rangesOf(c: Partial<Record<"oxygen_min" | "ph_min" | "ph_max" | "temp_min" | "temp_max", number | string | null>>): WaterRanges {
  const n = (v: unknown, d: number) => (v == null || v === "" || !Number.isFinite(Number(v)) ? d : Number(v));
  return {
    oxygenMin: n(c.oxygen_min, DEFAULT_RANGES.oxygenMin),
    phMin: n(c.ph_min, DEFAULT_RANGES.phMin),
    phMax: n(c.ph_max, DEFAULT_RANGES.phMax),
    tempMin: n(c.temp_min, DEFAULT_RANGES.tempMin),
    tempMax: n(c.temp_max, DEFAULT_RANGES.tempMax),
  };
}
