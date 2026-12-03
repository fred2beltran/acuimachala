"use server";
// Ajustes de Bodega (solo administración): conexión del ERP, bodegas y datos de cada producto.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";
import { num } from "@/lib/bodega";

const PATH = "/bodega/ajustes";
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
  if (error) back("error", dbError(error));
  revalidatePath("/bodega");
  back("ok", "Ajustes guardados");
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

export async function saveItem(f: FormData) {
  const { db, cid } = await admin();
  const code = s(f, "erp_code");
  if (!code) back("error", "Falta el código del producto", "#producto");
  const kg = num(s(f, "kg_per_unit"));
  const { error } = await db.from("feed_items").upsert({
    company_id: cid, erp_code: code,
    unit: s(f, "unit") === "kg" ? "kg" : "saco",
    kg_per_unit: kg && kg > 0 ? kg : 25,
    unit_cost: num(s(f, "unit_cost")),
    min_stock: num(s(f, "min_stock")),
    barcode: s(f, "barcode") || null,
    updated_at: new Date().toISOString(),
  });
  if (error) back("error", dbError(error), "#producto");
  revalidatePath("/bodega");
  back("ok", `Producto ${code} guardado`, "#producto");
}
