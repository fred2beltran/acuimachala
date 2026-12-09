"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";
import { isSource, monthRange, sourceDoc } from "@/lib/diarios";

const MISSING = "Falta ejecutar las migraciones 0023_cuentas_contables_producto.sql y 0024_diarios_por_movimiento.sql en Supabase.";

async function admin() {
  const ctx = await requireCompany();
  if (ctx.membership.role !== "admin") redirect("/");
  return { db: ctx.supabase, cid: ctx.membership.company_id };
}
const go = (periodo: string, key: "ok" | "error", msg: string): never =>
  redirect(`/diarios?periodo=${periodo}&${key}=${encodeURIComponent(msg)}`);
const errMsg = (e: { code?: string; message: string }) =>
  ["42P01", "PGRST205", "PGRST202", "42883"].includes(e.code ?? "") ? MISSING
    : e.code === "42501" ? "Solo la administración puede generar diarios." : e.message;

/** Arma o vuelve a armar los diarios del mes que aún no se exportaron (después de configurar cuentas, por ejemplo). */
export async function rebuildEntries(f: FormData) {
  const { db, cid } = await admin();
  const r = monthRange(String(f.get("periodo") ?? ""));
  const { data, error } = await db.rpc("accounting_rebuild", { cid, d1: r.from, d2: r.to });
  if (error) go(r.month, "error", errMsg(error));
  revalidatePath("/diarios");
  go(r.month, "ok", `Diarios actualizados: ${data ?? 0} movimientos revisados`);
}

/** Marca como exportado el diario listo de un tipo de movimiento del mes (o todos sin tipo): ya no se vuelve a armar. */
export async function markExported(f: FormData) {
  const { db, cid } = await admin();
  const r = monthRange(String(f.get("periodo") ?? ""));
  const tipo = f.get("tipo");
  let q = db.from("accounting_entries").update({ exported_at: new Date().toISOString() })
    .eq("company_id", cid).eq("status", "listo").is("exported_at", null).gte("date", r.from).lte("date", r.to);
  if (isSource(tipo)) q = q.eq("source", tipo);
  const { data, error } = await q.select("id");
  if (error) go(r.month, "error", errMsg(error));
  revalidatePath("/diarios");
  const n = data?.length ?? 0;
  go(r.month, "ok", isSource(tipo)
    ? `${sourceDoc(r.month, tipo)} marcado como exportado (${n} ${n === 1 ? "movimiento" : "movimientos"})`
    : `${n} movimientos marcados como exportados`);
}
