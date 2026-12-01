// Cola de registros de campo guardados en el teléfono cuando no hay señal.
// Cada registro lleva su propio id (uuid) para que reenviarlo nunca lo duplique.

export type Kind = "feedings" | "water_readings" | "samplings";
export type Pending = {
  id: string;
  kind: Kind;
  company_id: string;
  cycle_id: string;
  pond: string;
  row: Record<string, unknown>;
  saved_at: string;
  error?: string;
};
export type InsertError = { code?: string; message: string } | null;
export type Insert = (kind: Kind, row: Record<string, unknown>) => Promise<{ error: InsertError }>;

export const KIND_LABEL: Record<Kind, string> = { feedings: "Alimentación", water_readings: "Calidad de agua", samplings: "Muestreo" };

const text = (v: string | undefined) => (v == null || v.trim() === "" ? null : v.trim());
const num = (v: string | undefined) => {
  const t = text(v);
  if (t == null) return null;
  const n = Number(t.replace(",", "."));
  return Number.isFinite(n) ? n : NaN;
};

/** Convierte lo escrito en el formulario en la fila a guardar, o explica qué falta. */
export function buildRow(kind: Kind, f: Record<string, string>): { row?: Record<string, unknown>; error?: string } {
  const bad = (row: Record<string, unknown>) => Object.entries(row).find(([, v]) => typeof v === "number" && Number.isNaN(v));
  let row: Record<string, unknown>;
  if (kind === "feedings") {
    row = { date: text(f.date), kg: num(f.kg), brand: text(f.brand), cost: num(f.cost) ?? 0 };
    if (!row.date) return { error: "Falta la fecha" };
    if (row.kg == null || (row.kg as number) < 0) return { error: "Escribe los kg de alimento" };
  } else if (kind === "water_readings") {
    const at = text(f.taken_at);
    row = {
      taken_at: at ? new Date(at).toISOString() : new Date().toISOString(),
      oxygen_mg_l: num(f.oxygen_mg_l),
      ph: num(f.ph),
      temp_c: num(f.temp_c),
      salinity_ppt: num(f.salinity_ppt),
      water_exchange_pct: num(f.water_exchange_pct),
    };
    if (["oxygen_mg_l", "ph", "temp_c", "salinity_ppt", "water_exchange_pct"].every((k) => row[k] == null))
      return { error: "Escribe al menos una medida" };
  } else {
    row = {
      date: text(f.date),
      avg_weight_g: num(f.avg_weight_g),
      estimated_population: num(f.estimated_population),
      mortality_count: num(f.mortality_count) ?? 0,
      notes: text(f.notes),
    };
    if (!row.date) return { error: "Falta la fecha" };
    if (row.avg_weight_g == null || !((row.avg_weight_g as number) > 0)) return { error: "Escribe el peso promedio" };
  }
  const b = bad(row);
  if (b) return { error: `Valor no válido en ${b[0]}` };
  return { row };
}

/** Sin código de base de datos = no hubo conexión: se reintenta luego, sin marcar error. */
const isNetwork = (e: NonNullable<InsertError>) => !e.code || e.code === "PGRST301" || /fetch|network|load failed/i.test(e.message);

/**
 * Envía los pendientes en orden. Devuelve los que quedan en el teléfono:
 * - si se corta la señal, se detiene y conserva el resto tal cual;
 * - si la base rechaza uno (permiso, dato inválido), lo deja con el motivo para que el usuario lo revise.
 */
export async function syncQueue(items: Pending[], insert: Insert): Promise<{ sent: number; remaining: Pending[]; offline: boolean }> {
  const remaining: Pending[] = [];
  let sent = 0;
  for (let i = 0; i < items.length; i++) {
    const p = items[i];
    let error: InsertError;
    try {
      ({ error } = await insert(p.kind, { id: p.id, company_id: p.company_id, cycle_id: p.cycle_id, ...p.row }));
    } catch (e) {
      error = { message: String(e) };
    }
    if (!error || error.code === "23505") {
      sent++; // 23505: ya estaba guardado de un envío anterior
    } else if (isNetwork(error)) {
      return { sent, remaining: [...remaining, ...items.slice(i)], offline: true };
    } else {
      remaining.push({ ...p, error: error.code === "42501" ? "Tu usuario no tiene permiso para este registro" : error.message });
    }
  }
  return { sent, remaining, offline: false };
}

export const QUEUE_KEY = "zora.pendientes.v1";
export const CYCLES_KEY = "zora.ciclos.v1";

export function load<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}
/** Evento que avisa al menú que cambió la cantidad de registros pendientes. */
export const QUEUE_EVENT = "zora-cola";

export function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    if (key === QUEUE_KEY && typeof window !== "undefined") window.dispatchEvent(new Event(QUEUE_EVENT));
    return true;
  } catch {
    return false;
  }
}
