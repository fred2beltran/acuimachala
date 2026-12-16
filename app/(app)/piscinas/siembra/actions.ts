"use server";
// Siembra con larvas de la bodega del ERP: stock y costo de la línea 01-ACTIVOS BIOLOGICOS, leídos tal cual.
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { requireCompany } from "@/lib/data";
import { dayIn } from "@/lib/acciones";
import type { StockItem } from "@/lib/bodega";
import { loadWarehouseStock } from "@/lib/inventario-erp";
import { pushCostCentersAfterChange } from "@/lib/centros-erp";
import { pushAfterSave } from "@/lib/descargos-erp";
import { pushEntriesAfterSave } from "@/lib/diarios-erp";
import { checkSowing, larvaItems, type SowingForm } from "@/lib/siembra";

export type LarvaStockResult = { ok: true; items: StockItem[]; at: string } | { ok: false; message: string };
export type SowResult = { ok: true; cycleId: string } | { ok: false; message: string; items?: StockItem[] };

/** Larvas de la bodega (línea 01-ACTIVOS BIOLOGICOS), tal como las da el ERP. */
export async function larvaStockAction(warehouseId: string): Promise<LarvaStockResult> {
  const { supabase, membership, connectionId } = await requireCompany();
  if (!warehouseId) return { ok: false, message: "Elige la bodega" };
  const r = await loadWarehouseStock(supabase, membership.company_id, warehouseId, undefined, connectionId);
  return r.ok ? { ok: true, items: larvaItems(r.items), at: new Date().toISOString() } : { ok: false, message: r.message };
}

/**
 * Grabar: vuelve a leer stock y costo de la larva en el ERP y registra la siembra en la corrida iniciada de la piscina
 * (o crea la corrida con la fecha de siembra como inicio, si no se inició) con el costo cantidad × costo promedio del ERP
 * (va a la etapa 20 Siembra), y deja la piscina Activa.
 * Grabada, la salida de la larva se graba en el ERP como egreso (saeminv/saedmov) en ese momento, si el envío está
 * activo (migración 0042), después de crear los centros de costo de la corrida.
 */
export async function sowAction(f: SowingForm): Promise<SowResult> {
  const { supabase, membership, user, connectionId } = await requireCompany();
  const cid = membership.company_id;
  if (membership.role !== "admin") return { ok: false, message: "Solo la administración registra siembras." };
  if (!f.warehouse_id) return { ok: false, message: "Elige la bodega" };

  const perQ = supabase.from("cost_periods").select("period").eq("company_id", cid).neq("status", "abierto");
  const [stock, pondsRes, periodsRes] = await Promise.all([
    loadWarehouseStock(supabase, cid, f.warehouse_id, f.item_code ? [f.item_code] : undefined, connectionId),
    supabase.from("ponds").select("id, farm_id, cycles(id, closed_at, start_date, stocking_date)").eq("company_id", cid),
    connectionId ? perQ.eq("connection_id", connectionId) : perQ,
  ]);
  if (!stock.ok) return { ok: false, message: `No se pudo leer el stock del ERP: ${stock.message}` };
  const items = larvaItems(stock.items);
  type P = { id: string; farm_id: string | null; cycles: { id: string; closed_at: string | null; start_date: string; stocking_date: string | null }[] | null };
  const pondRows = (pondsRes.data ?? []) as P[];
  const openOf = (p: P) => (p.cycles ?? []).find((c) => c.closed_at == null);
  // Libre para sembrar: sin corrida abierta o con la corrida iniciada (preparación) y aún sin sembrar.
  const freePonds = new Map(pondRows.filter((p) => !openOf(p)?.stocking_date).map((p) => [p.id, p.farm_id]));
  const starts = new Map(pondRows.flatMap((p) => { const o = openOf(p); return o ? [[p.id, o.start_date] as [string, string]] : []; }));
  const closedPeriods = ((periodsRes.data ?? []) as { period: string }[]).map((p) => p.period.slice(0, 7));
  const check = checkSowing(f, new Map(items.map((i) => [i.code, i])), { today: dayIn(), closedPeriods, freePonds, starts });
  if (check.errors.length) return { ok: false, message: check.errors.join(" · "), items };

  const it = items.find((i) => i.code === f.item_code)!;
  const qty = Number(String(f.qty).replace(",", "."));
  const started = openOf(pondRows.find((p) => p.id === f.pond_id)!);
  const sowing = {
    stocking_date: f.date,
    larvae_stocked: check.larvae,
    stocking_weight_g: Number((f.weight_g || "0").replace(",", ".")) || 0,
    larvae_cost: check.usd,
    hatchery: f.hatchery.trim() || null,
    // Origen de la larva (migración 0022) y conexión ERP (migración 0071).
    larvae_warehouse_id: f.warehouse_id,
    larvae_connection_id: connectionId,
    larvae_item_code: it.code,
    larvae_item_name: it.name,
    larvae_unit_name: it.unitName,
    larvae_qty: qty,
    larvae_unit_cost: check.unitCost,
  };
  const { data, error } = started
    ? await supabase.from("cycles").update(sowing).eq("id", started.id).eq("company_id", cid).is("stocking_date", null).select("id").single()
    : await supabase.from("cycles").insert({ company_id: cid, pond_id: f.pond_id, start_date: f.date, ...sowing }).select("id").single();
  if (error) {
    if (error.code === "42703" || error.code === "PGRST204") return { ok: false, message: "Falta ejecutar la migración 0022_siembra_larvas_erp.sql en Supabase" };
    if (error.code === "23505") return { ok: false, message: "Esa piscina ya tiene una corrida abierta" };
    if (error.code === "PGRST116") return { ok: false, message: "Esa corrida ya se sembró" };
    return { ok: false, message: error.message };
  }
  // Si la corrida nació con la siembra, sus centros van a TODAS las conexiones ERP activas (AZ y PL).
  if (!started) await pushCostCentersAfterChange(supabase, cid);
  // Con corrida abierta, la piscina queda Activa (0021).
  await supabase.from("ponds").update({ status: "activa" }).eq("id", f.pond_id).eq("company_id", cid);
  revalidatePath("/piscinas");
  revalidatePath("/costos", "layout");
  const cycleId = data.id as string;
  // Primero el egreso de la larva; después el diario de la siembra, ambos estrictamente en la conexión activa.
  after(async () => {
    await pushAfterSave(supabase, cid, { cycleId }, connectionId);
    await pushEntriesAfterSave(supabase, cid, user.id, { source: "siembra", sourceId: cycleId, connectionId });
  });
  return { ok: true, cycleId };
}
