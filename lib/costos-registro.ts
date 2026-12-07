// Datos del formulario "Registrar costo" (migración 0013): categorías, proveedores,
// camaroneras y ciclos activos. Sin la migración, devuelve listas vacías y `ready: false`.
import type { supabaseServer } from "./supabase/server";

type Db = Awaited<ReturnType<typeof supabaseServer>>;

export type CostCategory = { id: string; name: string; element_code: string; is_base: boolean };
export type Supplier = { id: string; name: string; ruc: string | null };
export type CostCycle = { id: string; label: string; farm_id: string | null; stocking_date: string };
export type CostFarm = { id: string; name: string; activeCycles: number };

export type CostOptions = {
  ready: boolean;
  categories: CostCategory[];
  suppliers: Supplier[];
  cycles: CostCycle[];
  farms: CostFarm[];
};

/** Lo que necesita el formulario de costos. `extraCycleId`: el ciclo del registro que se edita, aunque esté cerrado. */
export async function loadCostOptions(db: Db, cid: string, day: string, extraCycleId?: string | null): Promise<CostOptions> {
  const [cats, sups, cycles, farms, active] = await Promise.all([
    db.from("cost_categories").select("id, name, element_code, is_base").eq("company_id", cid).eq("active", true).order("name"),
    db.from("suppliers").select("id, name, ruc").eq("company_id", cid).eq("active", true).order("name"),
    db.from("cycles").select("id, start_date, stocking_date, closed_at, ponds(name, farm_id)").eq("company_id", cid)
      .or(extraCycleId ? `closed_at.is.null,id.eq.${extraCycleId}` : "closed_at.is.null").order("stocking_date"),
    db.from("farms").select("id, code, name").eq("company_id", cid).order("code"),
    db.rpc("farm_active_cycles", { cid, d: day }),
  ]);
  const activeBy = new Map(((active.data ?? []) as { farm_id: string | null; cycles: number }[]).map((r) => [r.farm_id, r.cycles]));
  const list = (cycles.data ?? []) as unknown as { id: string; start_date?: string; stocking_date: string | null; closed_at: string | null; ponds: { name: string; farm_id: string | null } | null }[];
  const farmList = ((farms.data ?? []) as { id: string; code: string; name: string }[]).filter((f) => f.code !== "00" || activeBy.has(f.id));
  return {
    ready: !cats.error,
    categories: (cats.data ?? []) as CostCategory[],
    suppliers: (sups.data ?? []) as Supplier[],
    cycles: list
      .map((c) => ({
        id: c.id,
        label: `${c.ponds?.name ?? "Piscina"} · ${c.stocking_date ? `sembrada el ${c.stocking_date.split("-").reverse().join("/")}` : `en preparación desde ${(c.start_date ?? "").split("-").reverse().join("/")}`}${c.closed_at ? " (cerrado)" : ""}`,
        farm_id: c.ponds?.farm_id ?? null,
        stocking_date: c.stocking_date ?? c.start_date ?? "",
      }))
      .sort((a, b) => a.label.localeCompare(b.label, "es", { numeric: true })),
    farms: farmList.map((f) => ({ id: f.id, name: farmList.length > 1 ? `${f.code} · ${f.name}` : f.name, activeCycles: activeBy.get(f.id) ?? 0 })),
  };
}
