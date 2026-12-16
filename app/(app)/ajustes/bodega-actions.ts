"use server";
// Ajustes › Descargo de bodega (solo administración): conexión del ERP y bodegas. Los productos son del ERP (solo lectura).
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";
import { num } from "@/lib/bodega";
import { SOURCES, type Source } from "@/lib/diarios";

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
    updated_at: new Date().toISOString(),
  });
  if (error) back("error", dbError(error), "#descargo-bodega");
  revalidatePath("/", "layout");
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

/** Cosecha al ERP como ingreso de producción (0049): modo, transacción (005), bodega (4), productos y cuentas de inventario (debe). */
export async function saveIngErp(f: FormData) {
  const { db, cid } = await admin();
  const mode = s(f, "erp_ing_mode");
  const tran = s(f, "erp_ing_tran").toUpperCase();
  const bodega = s(f, "harvest_warehouse_code");
  const entero = s(f, "harvest_item_code");
  const cola = s(f, "harvest_item_code_cola");
  const enteroAcc = s(f, "harvest_entero_account") || "1.1.07.01.001";
  const enteroName = s(f, "harvest_entero_name") || "CAMARÓN ENTERO COSECHADO";
  const colaAcc = s(f, "harvest_cola_account") || "1.1.07.01.002";
  const colaName = s(f, "harvest_cola_name") || "CAMARÓN COLA COSECHADO";
  const H = "#cosecha-erp";
  const accOk = (v: string) => /^[0-9]+(\.[0-9]+)*$/.test(v);
  if (!["apagado", "vista_previa", "activo"].includes(mode)) back("error", "Elige un modo", H);
  if (!/^[A-Z0-9]{1,5}$/.test(tran)) back("error", "La transacción del ERP es un código de hasta 5 letras o números (por ejemplo 005)", H);
  if (!/^\d{1,10}$/.test(bodega)) back("error", "La bodega del ERP es un código numérico (por ejemplo 4)", H);
  if (!entero || !cola || entero.length > 40 || cola.length > 40) back("error", "Escribe los códigos del ERP del camarón entero y del camarón cola", H);
  if (!accOk(enteroAcc) || !accOk(colaAcc)) back("error", "La cuenta de inventario debe ser un código con números y puntos (por ejemplo 1.1.07.01.001)", H);
  const { data, error } = await db.from("inventory_settings")
    .update({
      erp_ing_mode: mode,
      erp_ing_tran: tran,
      harvest_warehouse_code: bodega,
      harvest_item_code: entero,
      harvest_item_code_cola: cola,
      harvest_entero_account: enteroAcc,
      harvest_entero_name: enteroName,
      harvest_cola_account: colaAcc,
      harvest_cola_name: colaName,
    })
    .eq("company_id", cid).select("company_id");
  if (error) back("error", ["42703", "PGRST204"].includes(error.code ?? "") ? "Falta ejecutar la migración 0049_cosecha_ingreso_erp.sql en Supabase" : dbError(error), H);
  if (!data?.length) back("error", "Primero guarda la conexión del ERP en Descargo de bodega", H);
  await db.rpc("accounting_rebuild", { cid, d1: "2000-01-01", d2: "2999-12-31", p_sources: ["cosecha"] satisfies Source[] });
  revalidatePath("/bodega");
  revalidatePath("/diarios");
  revalidatePath("/cuentas-contables");
  back("ok", mode === "activo" ? `Envío activo: cada cosecha registrada entra al ERP como ${tran} en la bodega ${bodega} (cuenta ${enteroAcc})` : mode === "apagado" ? "Envío de la cosecha al ERP apagado" : "Cosecha en vista previa: no se escribe en el ERP", H);
}

/** Ajustes › Diarios en el ERP (0063): modo, estado del asiento y tipo de diario (saetidu) por tipo de movimiento. */
export async function saveAstoErp(f: FormData) {
  const { db, cid } = await admin();
  const H = "#diarios-erp";
  const mode = s(f, "erp_asto_mode");
  const estado = s(f, "erp_asto_estado").toUpperCase();
  if (!["apagado", "vista_previa", "activo"].includes(mode)) back("error", "Elige un modo", H);
  if (!/^[A-Z]{1,2}$/.test(estado)) back("error", "El estado del asiento son 1 o 2 letras (MY = mayorizado)", H);
  const tidu: Record<string, string> = {};
  for (const k of Object.keys(SOURCES)) {
    const v = s(f, `tidu_${k}`);
    if (!/^\d{3}$/.test(v)) back("error", `El tipo de diario de ${SOURCES[k as keyof typeof SOURCES]} son 3 dígitos (por ejemplo 051)`, H);
    tidu[k] = v;
  }
  // Integración por tipo (0067): solo si el formulario la trae (sin la migración, la tabla no muestra los selectores).
  const integracion: Record<string, string> = {};
  for (const k of Object.keys(SOURCES)) {
    const v = s(f, `integ_${k}`);
    if (v && v !== "linea" && v !== "lote") back("error", `Elige en línea o en lote para ${SOURCES[k as keyof typeof SOURCES]}`, H);
    if (v) integracion[k] = v;
  }
  const cambios: Record<string, unknown> = { erp_asto_mode: mode, erp_asto_estado: estado, erp_asto_tidu: tidu };
  if (Object.keys(integracion).length) cambios.erp_asto_integracion = integracion;
  const { data, error } = await db.from("inventory_settings").update(cambios).eq("company_id", cid).select("company_id");
  if (error) back("error", ["42703", "PGRST204"].includes(error.code ?? "") ? `Falta ejecutar la migración ${cambios.erp_asto_integracion ? "0067_integracion_linea_lote.sql" : "0063_diarios_erp.sql"} en Supabase` : dbError(error), H);
  if (!data?.length) back("error", "Primero guarda la conexión del ERP en Descargo de bodega", H);
  revalidatePath("/diarios");
  back("ok", mode === "activo" ? "Diarios en el ERP activos: en Diarios aparece «Enviar al ERP»" : mode === "apagado" ? "Envío de diarios al ERP apagado: se exportan en Excel" : "Diarios en vista previa: se revisan en el ERP sin escribir", H);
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
