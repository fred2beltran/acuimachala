"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";
import { syncCostCenters, type SyncMode } from "@/lib/centros-erp";

const MISSING = "Falta ejecutar la migración 0041_centros_costo_erp.sql en Supabase.";
const go = (key: "ok" | "error", msg: string): never => redirect(`/centros-erp?${key}=${encodeURIComponent(msg)}`);

async function admin() {
  const ctx = await requireCompany();
  if (ctx.membership.role !== "admin") redirect("/");
  return { db: ctx.supabase, cid: ctx.membership.company_id, uid: ctx.user.id };
}

/** Apagado, vista previa o activo (Bodega › Ajustes guarda la conexión; aquí solo el modo). */
export async function setSyncMode(f: FormData) {
  const { db, cid } = await admin();
  const mode = String(f.get("mode") ?? "") as SyncMode;
  if (!["apagado", "vista_previa", "activo"].includes(mode)) go("error", "Elige un modo.");
  const { data, error } = await db.from("inventory_settings").update({ erp_cc_mode: mode }).eq("company_id", cid).select("company_id");
  if (error) go("error", ["42703", "PGRST204"].includes(error.code ?? "") ? MISSING : error.message);
  if (!data?.length) go("error", "Primero configura la conexión del ERP en Ajustes › Descargo de bodega.");
  revalidatePath("/centros-erp");
  go("ok", mode === "activo" ? "Envío activo: los centros nuevos se crearán en el ERP" : mode === "apagado" ? "Envío apagado" : "Modo vista previa: no se escribe en el ERP");
}

/** Envía ahora lo pendiente (y reintenta lo que dio error). Solo escribe si el modo es «activo». */
export async function sendPending() {
  const { db, cid, uid } = await admin();
  // Usuario creador en el ERP: la cédula de quien creó cada centro; si no la hay, la de quien envía.
  const { data: me } = await db.from("memberships").select("cedula").eq("company_id", cid).eq("user_id", uid).maybeSingle();
  const r = await syncCostCenters(db, cid, { cedula: (me as { cedula?: string | null } | null)?.cedula ?? null });
  revalidatePath("/centros-erp");
  go(r.ok ? "ok" : "error", r.message);
}
