"use server";
// Registro de costos (antes "gastos"): de un ciclo o de todos los ciclos activos de una camaronera.
// Los de todos los ciclos van al centro de servicio de la camaronera y se prorratean (migración 0013).
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";
import { periodEnd, periodOf } from "@/lib/costos";
import { buildRecord, docLabel, isMissingColumn, type RecordContext } from "@/lib/registro";

type Db = Awaited<ReturnType<typeof requireCompany>>["supabase"];
type Row = Record<string, unknown>;

const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return v == null || String(v).trim() === "" ? null : String(v).trim();
};
const values = (f: FormData) => Object.fromEntries([...f.entries()].filter(([k]) => !k.startsWith("$")).map(([k, v]) => [k, String(v)]));
/** Solo direcciones de la app (nada de otros sitios). */
const safePath = (p: string | null, fallback: string) => (p && p.startsWith("/") && !p.startsWith("//") ? p : fallback);
const withParam = (path: string, key: string, value: string) => `${path}${path.includes("?") ? "&" : "?"}${key}=${encodeURIComponent(value)}`;

const MIGRATION = "Para registrar costos con categorías, proveedores y prorrateo falta ejecutar la migración 0013 en Supabase.";
function friendly(error: { code?: string; message: string }): string {
  if (isMissingColumn(error) || error.code === "42P01" || error.code === "PGRST205") return MIGRATION;
  switch (error.code) {
    case "42501": return "Solo la administración registra y corrige costos.";
    case "23505": return "Ya existe uno con ese nombre.";
    case "23514": return "Algún valor está fuera de lo permitido. Revisa los datos.";
    case "23502": return "Falta llenar un dato obligatorio.";
    case "22P02": case "22007": case "22008": return "Algún dato no tiene el formato correcto. Revisa números y fechas.";
    default: return error.message;
  }
}

async function cycleCtx(db: Db, cycleId: string) {
  const { data } = await db.from("cycles").select("company_id, stocking_date, larvae_stocked, ponds(hectares)").eq("id", cycleId).maybeSingle();
  if (!data) return null;
  const pond = data.ponds as unknown as { hectares: number | string } | null;
  const ctx: RecordContext = { stockingDate: data.stocking_date as string, larvaeStocked: Number(data.larvae_stocked), hectares: pond ? Number(pond.hectares) : undefined };
  return { company_id: data.company_id as string, ctx };
}

/** Nombre de la categoría y del proveedor elegidos (se guardan también como texto para el ERP y el Excel). */
async function names(db: Db, companyId: string, f: FormData) {
  const categoryId = str(f, "category_id");
  const supplierId = str(f, "supplier_id");
  const [cat, sup] = await Promise.all([
    categoryId ? db.from("cost_categories").select("name").eq("id", categoryId).eq("company_id", companyId).maybeSingle() : null,
    supplierId ? db.from("suppliers").select("name").eq("id", supplierId).eq("company_id", companyId).maybeSingle() : null,
  ]);
  return {
    categoryId: cat?.data ? categoryId : null,
    category: (cat?.data?.name as string | undefined) ?? null,
    supplierId: sup?.data ? supplierId : null,
    supplier: (sup?.data?.name as string | undefined) ?? null,
    error: cat?.error ?? sup?.error ?? null,
  };
}

/** Vuelve a correr el prorrateo del mes (reemplaza el anterior). Devuelve una frase para el mensaje. */
async function prorate(db: Db, companyId: string, date: string): Promise<string> {
  const { data: run, error } = await db.rpc("run_allocation", { cid: companyId, p: periodOf(date) });
  if (error) return ` No se pudo prorratear (${error.message}); córrelo en Costos › Prorrateo.`;
  const { data } = await db.from("allocation_runs").select("warnings").eq("id", run as string).maybeSingle();
  const warns = (data?.warnings as string[] | undefined) ?? [];
  return warns.length > 0 ? ` Aviso del prorrateo: ${warns.join("; ")}.` : " y se prorrateó entre los ciclos activos";
}

function refresh(cycleId?: unknown) {
  revalidatePath("/costos", "layout");
  revalidatePath("/");
  if (typeof cycleId === "string") revalidatePath(`/ciclos/${cycleId}`);
}

/** Registra un costo nuevo. */
export async function saveCost(f: FormData) {
  const { supabase: db, membership } = await requireCompany();
  const back = safePath(str(f, "back"), "/costos/registros");
  const retry = safePath(str(f, "retry"), back);
  const fail = (m: string): never => redirect(withParam(retry, "error", m));
  const toAll = str(f, "assign") === "todos";

  let companyId = membership.company_id;
  let ctx: RecordContext = {};
  const cycleId = toAll ? null : str(f, "cycle_id");
  const farmId = toAll ? str(f, "farm_id") : null;
  if (toAll) {
    if (!farmId) fail("Elige la camaronera cuyos ciclos activos comparten el costo.");
    const { data: farm } = await db.from("farms").select("company_id").eq("id", farmId!).maybeSingle();
    if (!farm) fail("No se encontró la camaronera.");
    companyId = farm!.company_id as string;
  } else {
    if (!cycleId) fail("Elige el ciclo del costo.");
    const c = await cycleCtx(db, cycleId!);
    if (!c) fail("No se encontró el ciclo.");
    companyId = c!.company_id;
    ctx = c!.ctx;
  }

  const n = await names(db, companyId, f);
  if (n.error) fail(friendly(n.error));
  if (!n.categoryId) fail("Elige la categoría.");
  const built = buildRecord("expenses", { ...values(f), category: n.category ?? "", supplier: n.supplier ?? "" }, ctx);
  if (!built.row) fail(built.error ?? "Revisa los datos");
  const row: Row = { ...built.row, company_id: companyId, cycle_id: cycleId, category_id: n.categoryId };
  if (n.supplierId) row.supplier_id = n.supplierId;
  if (toAll) { row.farm_id = farmId; delete row.phase_code; }

  const { data, error } = await db.from("expenses").insert(row).select("doc_number, date").single();
  if (error) fail(friendly(error));
  const num = docLabel("expenses", data!.doc_number as number | null);
  let msg = `Costo ${num} guardado`.replace("  ", " ");
  if (toAll) msg += await prorate(db, companyId, data!.date as string);
  refresh(cycleId);
  redirect(withParam(back, "ok", msg));
}

/** Corrige un costo (queda en el historial). La asignación (ciclo o todos) no cambia. */
export async function updateCost(f: FormData) {
  const { supabase: db } = await requireCompany();
  const id = str(f, "id") ?? "";
  const back = safePath(str(f, "back"), "/costos/registros");
  const retry = safePath(str(f, "retry"), back);
  const fail = (m: string): never => redirect(withParam(retry, "error", m));

  const { data: old } = await db.from("expenses").select("company_id, cycle_id, farm_id, date").eq("id", id).maybeSingle();
  if (!old) fail("No se encontró el costo.");
  const companyId = old!.company_id as string;
  const ctx = old!.cycle_id ? (await cycleCtx(db, old!.cycle_id as string))?.ctx ?? {} : {};
  const n = await names(db, companyId, f);
  if (n.error) fail(friendly(n.error));
  if (!n.categoryId) fail("Elige la categoría.");
  const built = buildRecord("expenses", { ...values(f), category: n.category ?? "", supplier: n.supplier ?? "" }, ctx, { update: true });
  if (!built.row) fail(built.error ?? "Revisa los datos");
  const row: Row = { ...built.row, category_id: n.categoryId, supplier_id: n.supplierId };
  if (!old!.cycle_id) delete row.phase_code;

  const { data, error } = await db.from("expenses").update(row).eq("id", id).select("doc_number, date").maybeSingle();
  if (error) fail(friendly(error));
  if (!data) fail("Solo la administración corrige costos.");
  let msg = `Costo ${docLabel("expenses", data!.doc_number as number | null)} corregido`;
  if (!old!.cycle_id) {
    msg += await prorate(db, companyId, data!.date as string);
    if (periodOf(old!.date as string) !== periodOf(data!.date as string)) await prorate(db, companyId, old!.date as string);
  }
  refresh(old!.cycle_id);
  redirect(withParam(back, "ok", msg));
}

/** Anula o reactiva un costo. */
async function setVoided(f: FormData, voided: boolean) {
  const { supabase: db } = await requireCompany();
  const id = str(f, "id") ?? "";
  const back = safePath(str(f, "back"), "/costos/registros");
  const retry = safePath(str(f, "retry"), back);
  const fail = (m: string): never => redirect(withParam(retry, "error", m));
  const reason = str(f, "void_reason");
  if (voided && !reason) fail("Escribe el motivo de la anulación");
  const { data, error } = await db.from("expenses")
    .update(voided ? { voided_at: new Date().toISOString(), void_reason: reason } : { voided_at: null })
    .eq("id", id).select("doc_number, company_id, cycle_id, date").maybeSingle();
  if (error) fail(friendly(error));
  if (!data) fail("Solo la administración anula o reactiva costos.");
  let msg = `Costo ${docLabel("expenses", data!.doc_number as number | null)} ${voided ? "anulado" : "reactivado"}`;
  if (!data!.cycle_id) msg += await prorate(db, data!.company_id as string, data!.date as string);
  refresh(data!.cycle_id);
  redirect(withParam(back, "ok", msg));
}
export async function voidCost(f: FormData) { await setVoided(f, true); }
export async function restoreCost(f: FormData) { await setVoided(f, false); }

/** Copia al mes elegido los costos recurrentes del mes anterior (los que aún no se copiaron). */
export async function copyRecurring(f: FormData) {
  const { supabase: db, membership } = await requireCompany();
  const cid = membership.company_id;
  const period = periodOf(str(f, "period") ?? new Date().toISOString().slice(0, 10));
  const back = `/costos/registros?periodo=${period.slice(0, 7)}`;
  const prev = new Date(`${period}T00:00:00Z`);
  prev.setUTCMonth(prev.getUTCMonth() - 1);
  const prevPeriod = prev.toISOString().slice(0, 10);
  const COLS = "cycle_id, farm_id, date, category, category_id, supplier, supplier_id, payment_method, amount, quantity, unit, note, phase_code";
  const [src, cur, open] = await Promise.all([
    db.from("expenses").select(COLS).eq("company_id", cid).eq("recurring", true).is("voided_at", null).gte("date", prevPeriod).lte("date", periodEnd(prevPeriod)),
    db.from("expenses").select(COLS).eq("company_id", cid).eq("recurring", true).is("voided_at", null).gte("date", period).lte("date", periodEnd(period)),
    db.from("cycles").select("id").eq("company_id", cid).is("closed_at", null),
  ]);
  if (src.error) redirect(withParam(back, "error", friendly(src.error)));
  const openIds = new Set((open.data ?? []).map((c) => c.id as string));
  const key = (r: Row) => [r.cycle_id, r.farm_id, r.category_id, r.supplier_id, Number(r.amount)].join("|");
  const done = new Set((cur.data ?? []).map(key));
  const last = Number(periodEnd(period).slice(8, 10));
  const rows = (src.data ?? [])
    .filter((r) => !done.has(key(r)) && (r.cycle_id == null || openIds.has(r.cycle_id as string)))
    .map((r) => ({
      ...r,
      company_id: cid,
      recurring: true,
      date: `${period.slice(0, 8)}${String(Math.min(Number(String(r.date).slice(8, 10)), last)).padStart(2, "0")}`,
    }));
  if (rows.length === 0) redirect(withParam(back, "ok", "No hay costos recurrentes del mes anterior por copiar."));
  const { error } = await db.from("expenses").insert(rows);
  if (error) redirect(withParam(back, "error", friendly(error)));
  let msg = `${rows.length} ${rows.length === 1 ? "costo recurrente copiado" : "costos recurrentes copiados"}`;
  if (rows.some((r) => r.cycle_id == null)) msg += await prorate(db, cid, period);
  refresh();
  redirect(withParam(back, "ok", msg));
}

/** Nombre exacto sin distinguir mayúsculas (sin comodines). */
const likeExact = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);

// --- Listas del formulario (se llaman desde el navegador, sin recargar) -----------------------

type Result<T> = { ok: true; item: T } | { ok: false; error: string };

export async function addCostCategory(companyId: string, name: string, element: string): Promise<Result<{ id: string; name: string; element_code: string; is_base: boolean }>> {
  const { supabase: db } = await requireCompany();
  const clean = name.trim().replace(/\s+/g, " ");
  if (!clean) return { ok: false, error: "Escribe el nombre de la categoría." };
  if (clean.length > 60) return { ok: false, error: "El nombre es muy largo (máximo 60 letras)." };
  // Si existía y se había quitado, vuelve a la lista.
  const { data: prev } = await db.from("cost_categories").select("id, name, element_code, is_base, active").eq("company_id", companyId).ilike("name", likeExact(clean)).maybeSingle();
  if (prev) {
    if (prev.active) return { ok: false, error: `Ya existe la categoría «${prev.name}».` };
    const { error } = await db.from("cost_categories").update({ active: true, element_code: element }).eq("id", prev.id);
    if (error) return { ok: false, error: friendly(error) };
    return { ok: true, item: { id: prev.id, name: prev.name, element_code: element, is_base: prev.is_base } };
  }
  const { data, error } = await db.from("cost_categories").insert({ company_id: companyId, name: clean, element_code: element || "IND" })
    .select("id, name, element_code, is_base").single();
  if (error) return { ok: false, error: friendly(error) };
  return { ok: true, item: data };
}

/** Quita una categoría propia de la lista (los costos ya registrados la conservan). */
export async function removeCostCategory(id: string): Promise<Result<{ id: string }>> {
  const { supabase: db } = await requireCompany();
  const { data, error } = await db.from("cost_categories").update({ active: false }).eq("id", id).eq("is_base", false).select("id").maybeSingle();
  if (error) return { ok: false, error: friendly(error) };
  if (!data) return { ok: false, error: "Las categorías base no se pueden borrar." };
  return { ok: true, item: { id } };
}

export async function addSupplier(companyId: string, name: string, ruc: string): Promise<Result<{ id: string; name: string; ruc: string | null }>> {
  const { supabase: db } = await requireCompany();
  const clean = name.trim().replace(/\s+/g, " ");
  if (!clean) return { ok: false, error: "Escribe el nombre del proveedor." };
  const r = ruc.trim();
  if (r && !/^\d{10}(\d{3})?$/.test(r)) return { ok: false, error: "El RUC tiene 13 dígitos (o la cédula, 10)." };
  const { data: prev } = await db.from("suppliers").select("id, name, ruc, active").eq("company_id", companyId).ilike("name", likeExact(clean)).maybeSingle();
  if (prev) {
    if (!prev.active) await db.from("suppliers").update({ active: true }).eq("id", prev.id);
    return { ok: true, item: { id: prev.id, name: prev.name, ruc: prev.ruc } };
  }
  const { data, error } = await db.from("suppliers").insert({ company_id: companyId, name: clean, ruc: r || null }).select("id, name, ruc").single();
  if (error) return { ok: false, error: friendly(error) };
  return { ok: true, item: data };
}
