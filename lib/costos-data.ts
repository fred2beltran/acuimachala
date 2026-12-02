// Lecturas de costos desde Supabase (solo servidor).
import type { supabaseServer } from "./supabase/server";
import type { Center, CenterSum, Element, Mapping, Movement, Phase } from "./costos";

type Db = Awaited<ReturnType<typeof supabaseServer>>;
type Page<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

/** Lee todas las filas en páginas de 1000 (límite por consulta de Supabase). */
export async function fetchAll<T>(page: (from: number, to: number) => Page<T>, size = 1000): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += size) {
    const { data, error } = await page(from, from + size - 1);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < size) return out;
  }
}

export const loadCenters = (db: Db, cid: string) =>
  fetchAll<Center>((a, b) =>
    db.from("cost_centers")
      .select("id, parent_id, code, path, depth, name, kind, pond_id, cycle_id, farm_id, hectares, erp_code, valid_to")
      .eq("company_id", cid).order("path").range(a, b),
  );

export const loadElements = async (db: Db, cid: string) =>
  ((await db.from("cost_elements").select("id, code, name, behavior, sort_order").eq("company_id", cid).order("sort_order")).data ?? []) as Element[];

export const loadMappings = async (db: Db, cid: string) =>
  ((await db.from("account_mappings").select("cost_element_id, center_kind, debit_account, credit_account").eq("company_id", cid)).data ?? []) as Mapping[];

export const loadSums = (db: Db, cid: string, period: string) =>
  fetchAll<CenterSum>((a, b) => db.rpc("cost_center_sums", { cid, p: period }).range(a, b));

export const loadPeriodMovements = (db: Db, cid: string, period: string) =>
  fetchAll<Movement>((a, b) =>
    // "*" incluye phase_code cuando ya existe la migración 0008.
    db.from("cost_movements").select("*")
      .eq("company_id", cid).eq("period", period).order("date").order("id").range(a, b),
  );

export type PeriodStatus = "abierto" | "cerrado" | "exportado";
export async function periodStatus(db: Db, cid: string, period: string): Promise<PeriodStatus> {
  const { data } = await db.from("cost_periods").select("status").eq("company_id", cid).eq("period", period).maybeSingle();
  return (data?.status as PeriodStatus | undefined) ?? "abierto";
}

/** ¿Ya están las migraciones 0007 a 0009? Sin ellas, las pantallas de costos muestran cómo aplicarlas. */
export async function costsReady(db: Db): Promise<boolean> {
  const { error } = await db.from("cost_centers").select("farm_id").limit(1);
  return !error || !["42P01", "42703", "PGRST205", "PGRST204"].includes(error.code ?? "");
}

/** Fases de la corrida (migración 0008). Sin la migración devuelve una lista vacía. */
export const loadPhases = async (db: Db, cid: string) =>
  ((await db.from("cost_phases").select("code, name").eq("company_id", cid).order("sort_order")).data ?? []) as Phase[];

export type Farm = { id: string; code: string; name: string };
/** Camaroneras (migración 0009). Sin la migración devuelve una lista vacía. */
export const loadFarms = async (db: Db, cid: string) =>
  ((await db.from("farms").select("id, code, name").eq("company_id", cid).order("code")).data ?? []) as Farm[];
