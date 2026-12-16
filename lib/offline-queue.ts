// Cola de registros de campo guardados en el teléfono cuando no hay señal.
// Cada registro lleva su propio id (uuid) para que reenviarlo nunca lo duplique.
import { buildRecord, needsSamplingMigration, SAMPLING_MIGRATION_MSG, type BuildResult, type RecordContext } from "./registro";

export type Kind = "feedings" | "water_readings" | "samplings" | "harvests";
export type Pending = {
  id: string;
  kind: Kind;
  company_id: string;
  connection_id?: string | null;
  connection_code?: string | null;
  cycle_id: string;
  pond: string;
  row: Record<string, unknown>;
  saved_at: string;
  error?: string;
};
export type InsertError = { code?: string; message: string } | null;
export type Insert = (kind: Kind, row: Record<string, unknown>) => Promise<{ error: InsertError }>;

export const KIND_LABEL: Record<Kind, string> = { feedings: "Alimentación", water_readings: "Calidad de agua", samplings: "Muestreo", harvests: "Cosecha" };

/** Solo alimento y cosechas se aíslan por conexión ERP; agua y muestreos son globales sin aislamiento. */
export const isConnectionScopedKind = (kind: Kind) => kind === "feedings" || kind === "harvests";

/** Convierte lo escrito en el formulario en la fila a guardar, o explica qué falta (ver lib/registro.ts). */
export function buildRow(kind: Kind, f: Record<string, string>, ctx: RecordContext = {}): BuildResult {
  return buildRecord(kind, f, ctx);
}

/** Sin código de base de datos = no hubo conexión: se reintenta luego, sin marcar error. */
const isNetwork = (e: NonNullable<InsertError>) => !e.code || e.code === "PGRST301" || /fetch|network|load failed/i.test(e.message);

/**
 * Envía los pendientes en orden. Devuelve los que quedan en el teléfono:
 * - si `activeConnectionId` está definido, los registros de costo/cosecha de otra conexión se dejan intactos en la cola (sin cruzarse);
 * - si se corta la señal, se detiene y conserva el resto tal cual;
 * - si la base rechaza uno (permiso, dato inválido), lo deja con el motivo para que el usuario lo revise.
 */
export async function syncQueue(
  items: Pending[],
  insert: Insert,
  activeConnectionId?: string | null,
): Promise<{ sent: number; remaining: Pending[]; offline: boolean }> {
  const remaining: Pending[] = [];
  let sent = 0;
  for (let i = 0; i < items.length; i++) {
    const p = items[i];
    const scoped = isConnectionScopedKind(p.kind);
    if (scoped && activeConnectionId && p.connection_id && p.connection_id !== activeConnectionId) {
      remaining.push(p);
      continue;
    }
    const payload: Record<string, unknown> = {
      id: p.id,
      company_id: p.company_id,
      cycle_id: p.cycle_id,
      ...(scoped && p.connection_id ? { connection_id: p.connection_id } : {}),
      ...p.row,
    };
    let error: InsertError;
    try {
      ({ error } = await insert(p.kind, payload));
    } catch (e) {
      error = { message: String(e) };
    }
    if (!error || error.code === "23505") {
      sent++; // 23505: ya estaba guardado de un envío anterior
    } else if (isNetwork(error)) {
      return { sent, remaining: [...remaining, ...items.slice(i)], offline: true };
    } else {
      remaining.push({ ...p, error: error.code === "42501" ? "Tu usuario no tiene permiso para este registro" : needsSamplingMigration(error) ? SAMPLING_MIGRATION_MSG : error.message });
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
    if ((key === QUEUE_KEY || key.startsWith(`${QUEUE_KEY}.`)) && typeof window !== "undefined") window.dispatchEvent(new Event(QUEUE_EVENT));
    return true;
  } catch {
    return false;
  }
}
