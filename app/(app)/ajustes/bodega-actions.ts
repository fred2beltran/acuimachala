"use server";
// Ajustes › Descargo de bodega (solo administración): conexión del ERP y bodegas. Los productos son del ERP (solo lectura).
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";
import { num } from "@/lib/bodega";

const PATH = "/ajustes";
const back = (kind: "ok" | "error", msg: string, hash = ""): never => redirect(`${PATH}?${kind}=${encodeURIComponent(msg)}${hash}`);
const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

async function admin() {
  const ctx = await requireCompany();
  if (ctx.membership.role !== "admin") redirect("/bodega");
  return { db: ctx.supabase, cid: ctx.membership.company_id };
}

const dbError = (e: { code?: string; message: string }) =>
  e.code === "42P01" ? "Falta ejecutar la migración 0018_descargo_alimento.sql en Supabase"
  : e.code === "23505" ? "Ya existe ese código"
  : e.code === "23514" ? "Revisa los datos: hay un valor fuera de rango"
  : e.message;

export async function saveSettings(f: FormData) {
  const { db, cid } = await admin();
  const limit = s(f, "confirm_limit_usd");
  const { error } = await db.from("inventory_settings").upsert({
    company_id: cid,
    connection_id: s(f, "connection_id") || null,
    erp_company: s(f, "erp_company") || "1",
    erp_branch: s(f, "erp_branch") || "1",
    confirm_limit_usd: limit ? num(limit) : null,
    // Producto camarón del ERP: sus cuentas (movimiento cosecha) arman el diario de cada cosecha (0030).
    harvest_item_code: s(f, "harvest_item_code") || null,
    updated_at: new Date().toISOString(),
  });
  if (error) back("error", dbError(error), "#descargo-bodega");
  revalidatePath("/bodega");
  back("ok", "Ajustes del descargo de bodega guardados", "#descargo-bodega");
}

/** Envío de los descargos al ERP como egreso (0042): modo y transacción (C001). */
export async function saveInvErp(f: FormData) {
  const { db, cid } = await admin();
  const mode = s(f, "erp_inv_mode");
  const tran = s(f, "erp_inv_tran").toUpperCase();
  if (!["apagado", "vista_previa", "activo"].includes(mode)) back("error", "Elige un modo", "#egresos-erp");
  if (!/^[A-Z0-9]{1,5}$/.test(tran)) back("error", "La transacción del ERP es un código de hasta 5 letras o números (por ejemplo C001)", "#egresos-erp");
  const { data, error } = await db.from("inventory_settings").update({ erp_inv_mode: mode, erp_inv_tran: tran }).eq("company_id", cid).select("company_id");
  if (error) back("error", ["42703", "PGRST204"].includes(error.code ?? "") ? "Falta ejecutar la migración 0042_descargos_erp.sql en Supabase" : dbError(error), "#egresos-erp");
  if (!data?.length) back("error", "Primero guarda la conexión del ERP en Descargo de bodega", "#egresos-erp");
  revalidatePath("/bodega");
  back("ok", mode === "activo" ? `Envío activo: cada descargo grabado se graba en el ERP como ${tran}` : mode === "apagado" ? "Envío de descargos al ERP apagado" : "Modo vista previa: no se escribe en el ERP", "#egresos-erp");
}

export async function saveWarehouse(f: FormData) {
  const { db, cid } = await admin();
  const id = s(f, "id");
  const row = { erp_code: s(f, "erp_code"), name: s(f, "name"), farm_id: s(f, "farm_id") || null, active: f.get("active") !== "0" };
  if (!row.erp_code || !row.name) back("error", "Escribe el código del ERP y el nombre de la bodega", "#bodegas");
  const { error } = id
    ? await db.from("warehouses").update(row).eq("id", id).eq("company_id", cid)
    : await db.from("warehouses").insert({ ...row, company_id: cid });
  if (error) back("error", dbError(error), "#bodegas");
  revalidatePath("/bodega");
  back("ok", id ? "Bodega actualizada" : "Bodega creada", "#bodegas");
}
