// Semáforo de cada piscina en el Dashboard. Función pura: fácil de probar y de explicar.
import { daysBetween, type WaterAlert } from "./kpis";

export type Light = "rojo" | "amarillo" | "verde";
export type PondStatus = { light: Light; label: string; reasons: string[] };
export type Signal = { level: "rojo" | "amarillo"; reason: string };

/** Horas sin lectura de agua a partir de las cuales se pide atención. */
export const WATER_MAX_HOURS = 36;
/** Días sin muestreo a partir de los cuales se pide atención. */
export const SAMPLING_MAX_DAYS = 10;

export const LIGHT_LABEL: Record<Light, string> = { rojo: "Atender ya", amarillo: "Revisar", verde: "Al día" };

/**
 * Rojo: la última lectura de agua está fuera de rango, o la supervivencia cayó de golpe.
 * Amarillo: falta información reciente (agua o muestreo).
 * Verde: todo en rango y al día.
 */
export function pondStatus(input: {
  alerts: WaterAlert[];
  lastWaterAt: string | null; // ISO
  lastSamplingDate: string | null; // YYYY-MM-DD
  stockingDate: string; // YYYY-MM-DD
  now: Date;
  /** Señales de producción (alimento, supervivencia): ver lib/dashboard.ts. */
  signals?: Signal[];
}): PondStatus {
  const { alerts, lastWaterAt, lastSamplingDate, stockingDate, now, signals = [] } = input;
  const critical = [...alerts.map((a) => a.message), ...signals.filter((s) => s.level === "rojo").map((s) => s.reason)];
  if (critical.length > 0) return { light: "rojo", label: LIGHT_LABEL.rojo, reasons: critical };

  const reasons: string[] = signals.map((s) => s.reason);
  const today = now.toISOString().slice(0, 10);
  if (!lastWaterAt) reasons.push("Sin lecturas de agua");
  else {
    const hours = (now.getTime() - Date.parse(lastWaterAt)) / 3_600_000;
    if (hours > WATER_MAX_HOURS) reasons.push(`Sin lectura de agua hace ${Math.floor(hours / 24)} día(s)`);
  }
  const since = lastSamplingDate ?? stockingDate;
  const days = daysBetween(since, today);
  if (days > SAMPLING_MAX_DAYS) reasons.push(lastSamplingDate ? `Último muestreo hace ${days} días` : `Sin muestreo en ${days} días de cultivo`);

  return reasons.length > 0
    ? { light: "amarillo", label: LIGHT_LABEL.amarillo, reasons }
    : { light: "verde", label: LIGHT_LABEL.verde, reasons: ["Agua en rango y muestreo al día"] };
}
