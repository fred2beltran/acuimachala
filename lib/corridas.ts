/**
 * Corridas (nivel 4 de la estructura, migración 0033): una corrida empieza al iniciar la preparación de la piscina.
 * Aquí lo que ve el usuario antes de crearla: el nombre del centro de costo y si choca con otra corrida del mes.
 */

/**
 * «CAM 80. PISCINA 02. CORRIDA 07-12-2026», igual que cost_pond_label + corrida en la base.
 * Pre-criadero (501 a 599): «CAM 80. PRE-CRIADERO 01. LOTE/CORRIDA 12-2026» (migración 0034).
 */
export function corridaNombre(farmCode: string | null | undefined, pondNumber: number | null | undefined, start: string): string {
  const num = pondNumber ?? 0;
  const p = num < 100 ? String(num).padStart(2, "0") : String(num);
  const [y, m, d] = start.slice(0, 10).split("-");
  if (num >= 501 && num <= 599) return `CAM ${farmCode || "00"}. PRE-CRIADERO ${String(num - 500).padStart(2, "0")}. LOTE/CORRIDA ${m}-${y}`;
  return `CAM ${farmCode || "00"}. PISCINA ${p}. CORRIDA ${d}-${m}-${y}`;
}

/** Código del nivel 4: 1.80.002.2612 (año y mes de la fecha de inicio). */
export function corridaCodigo(farmCode: string | null | undefined, pondNumber: number | null | undefined, start: string): string {
  return `1.${farmCode || "00"}.${String(pondNumber ?? 0).padStart(3, "0")}.${start.slice(2, 4)}${start.slice(5, 7)}`;
}

export type PondCorridas = { open: boolean; months: string[] };

/**
 * Por qué no se puede iniciar una corrida en esa piscina con esa fecha, o null si se puede.
 * Reglas de la base: una sola corrida abierta por piscina y no dos corridas que empiecen el mismo mes.
 */
export function corridaBloqueo(p: PondCorridas, start: string, today: string): string | null {
  if (p.open) return "ya tiene una corrida abierta";
  if (!start) return "falta la fecha de inicio";
  if (start > today) return "la fecha no puede ser futura";
  if (p.months.includes(start.slice(0, 7))) return "ya tuvo una corrida que empezó ese mes";
  return null;
}
