// Transferencias biológicas pre-criadero → piscina (migración 0034).
// La base hace el reparto y el asiento; aquí está lo mismo para la vista previa del formulario y sus pruebas.

export type Basis = "juveniles" | "libras";
export type TransferLine = { origin: string; dest: string; juveniles: string; pounds: string };

/** Número de documento: TRB-000001 (histórico) o PL-TRB-000001 / AZ-TRB-000002. */
export const transferLabel = (n: number | null | undefined, prefix?: string | null) => {
  const pre = (prefix ?? "").trim().toUpperCase();
  if (!n) return pre ? `${pre}-TRB-nuevo` : "TRB-nuevo";
  const base = `TRB-${String(n).padStart(6, "0")}`;
  return pre ? `${pre}-${base}` : base;
};

/** Pre-criadero 01 = número 501. */
export const isPrecriaderoNumber = (n: number | null | undefined) => n != null && n >= 501 && n <= 599;

/** «Pre-criadero 01» o «Piscina 02», para mostrar sin el código. */
export function pondKindLabel(kind: string | null | undefined, number: number | null | undefined) {
  if (kind === "precriadero") return `Pre-criadero ${String(Math.max(0, (number ?? 500) - 500)).padStart(2, "0")}`;
  return `Piscina ${String(number ?? 0).padStart(2, "0")}`;
}

const num = (s: string | number | null | undefined) => {
  if (typeof s === "number") return s;
  const v = Number(String(s ?? "").trim().replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(v) ? v : NaN;
};

/** Reparte un monto por pesos al centavo; el último lleva la diferencia (igual que split_by_weight en la base). */
export function splitByWeight(total: number, weights: number[]): number[] {
  const cents = Math.round(total * 100);
  const w = weights.reduce((a, b) => a + b, 0);
  let acc = 0;
  return weights.map((x, i) => {
    const c = i === weights.length - 1 ? cents - acc : w === 0 ? 0 : Math.round((cents * x) / w);
    acc += c;
    return c / 100;
  });
}

/** Participación de cada destino en el lote, en %, con 6 decimales; suma 100 exacto. */
export function sharesPct(weights: number[]): number[] {
  const w = weights.reduce((a, b) => a + b, 0);
  let acc = 0;
  return weights.map((x, i) => {
    if (i === weights.length - 1) return Math.round((100 - acc) * 1e6) / 1e6;
    const p = w === 0 ? 0 : Math.round(((100 * x) / w) * 1e6) / 1e6;
    acc += p;
    return p;
  });
}

export type PreviewLine = { index: number; origin: string; dest: string; juveniles: number; pounds: number | null; pct: number; cost: number | null };

/**
 * Costo que sale de un pre-criadero en esta transferencia (adendum de Freddy, 2026-12-07):
 * vaciado final = todo el saldo (la mortalidad queda en el costo del juvenil); parcial = saldo × juveniles ÷ disponibles.
 */
export function costToTransfer(balance: number, isFinal: boolean, juveniles: number, available: number | null | undefined): number {
  if (isFinal || balance <= 0) return Math.round(balance * 100) / 100;
  if (!available || available <= 0) return 0;
  return Math.round(((balance * juveniles) / available) * 100) / 100;
}

/**
 * Vista previa: por cada pre-criadero, el % de lo que sale en esta transferencia y el costo que lleva cada destino.
 * costs = costo acumulado de cada pre-criadero (solo lo ve la administración; sin él, cost = null).
 * available = juveniles disponibles (sembrados menos lo ya transferido), para la transferencia parcial.
 */
export function previewTransfer(lines: TransferLine[], basis: Basis, costs?: Map<string, number>, opts: { isFinal?: boolean; available?: Map<string, number> } = {}): PreviewLine[] {
  const parsed = lines.map((l, index) => ({ index, origin: l.origin, dest: l.dest, juveniles: num(l.juveniles), pounds: l.pounds.trim() ? num(l.pounds) : null }));
  const out: PreviewLine[] = [];
  const origins = [...new Set(parsed.filter((l) => l.origin).map((l) => l.origin))];
  for (const o of origins) {
    const mine = parsed.filter((l) => l.origin === o);
    const w = mine.map((l) => {
      const v = basis === "libras" ? l.pounds ?? 0 : l.juveniles;
      return Number.isFinite(v) && v > 0 ? v : 0;
    });
    const pct = sharesPct(w);
    const juv = mine.reduce((a, l) => a + (Number.isFinite(l.juveniles) && l.juveniles > 0 ? l.juveniles : 0), 0);
    const balance = costs?.get(o);
    const total = balance == null ? undefined : costToTransfer(balance, opts.isFinal ?? true, juv, opts.available?.get(o));
    const amounts = total == null ? null : splitByWeight(total, w);
    mine.forEach((l, i) => out.push({ ...l, juveniles: Number.isFinite(l.juveniles) ? l.juveniles : 0, pct: pct[i], cost: amounts ? amounts[i] : null }));
  }
  return out.sort((a, b) => a.index - b.index);
}

/** Lo que falta o no cuadra antes de grabar (la base vuelve a revisarlo todo). */
export function checkTransfer(f: { date: string; basis: Basis; lines: TransferLine[]; isFinal?: boolean | null; available?: Map<string, number> }, today: string): string[] {
  const errors: string[] = [];
  if (f.isFinal == null) errors.push("Indica si es parcial o vaciado final");
  if (!f.date) errors.push("Escribe la fecha");
  else if (f.date > today) errors.push("La fecha no puede ser futura");
  const lines = f.lines.filter((l) => l.origin || l.dest || l.juveniles.trim() || l.pounds.trim());
  if (!lines.length) errors.push("Agrega al menos un destino");
  const seen = new Set<string>();
  lines.forEach((l, i) => {
    const n = i + 1;
    if (!l.origin) errors.push(`Línea ${n}: elige el pre-criadero`);
    if (!l.dest) errors.push(`Línea ${n}: elige la piscina`);
    const j = num(l.juveniles);
    if (!(j > 0) || !Number.isInteger(j)) errors.push(`Línea ${n}: escribe los juveniles (número entero)`);
    const lb = l.pounds.trim() ? num(l.pounds) : null;
    if (lb != null && !(lb >= 0)) errors.push(`Línea ${n}: libras no válidas`);
    if (f.basis === "libras" && !(lb != null && lb > 0)) errors.push(`Línea ${n}: escribe las libras`);
    const key = `${l.origin}>${l.dest}`;
    if (l.origin && l.dest && seen.has(key)) errors.push(`Línea ${n}: ese pre-criadero y esa piscina ya están en otra línea`);
    seen.add(key);
  });
  // Parcial: no puede llevarse todos los disponibles (eso es el vaciado final).
  if (f.isFinal === false && f.available) {
    for (const o of new Set(lines.map((l) => l.origin).filter(Boolean))) {
      const juv = lines.filter((l) => l.origin === o).reduce((a, l) => a + (num(l.juveniles) || 0), 0);
      const av = f.available.get(o);
      if (av != null && juv >= av) errors.push(`Ese pre-criadero tiene ${av.toLocaleString("es-EC")} juveniles disponibles: si pasan todos, es vaciado final`);
    }
  }
  return errors;
}

/** Líneas listas para la base (bio_transfer_create). */
export function toPayload(lines: TransferLine[]) {
  return lines
    .filter((l) => l.origin && l.dest)
    .map((l) => ({ origin_cycle_id: l.origin, dest_cycle_id: l.dest, juveniles: num(l.juveniles), pounds: l.pounds.trim() ? num(l.pounds) : null }));
}

/** Peso promedio (g) de lo transferido: libras × 453,59237 / juveniles. */
export function avgWeightG(juveniles: number, pounds: number | null) {
  if (!pounds || !juveniles) return null;
  return (pounds * 453.59237) / juveniles;
}
