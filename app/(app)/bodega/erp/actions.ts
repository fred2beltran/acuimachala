"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";
import { checkErpCosts, syncIssues } from "@/lib/descargos-erp";

const go = (key: "ok" | "error", msg: string): never => redirect(`/bodega/erp?${key}=${encodeURIComponent(msg)}`);

/** Envía ahora lo pendiente (y reintenta lo que dio error), uno por uno, en la conexión activa. */
export async function sendPendingMoves(f: FormData) {
  const { supabase: db, membership, user, connectionId } = await requireCompany();
  if (membership.role !== "admin") redirect("/bodega");
  const syncId = String(f.get("sync_id") ?? "") || undefined;
  const { data: me } = await db.from("memberships").select("cedula").eq("company_id", membership.company_id).eq("user_id", user.id).maybeSingle();
  const r = await syncIssues(db, membership.company_id, { syncId, cedula: (me as { cedula?: string | null } | null)?.cedula ?? null, connectionId });
  revalidatePath("/bodega");
  go(r.ok ? "ok" : "error", syncId && r.resultados[0] ? `${r.resultados[0].documento}: ${r.resultados[0].mensaje}` : r.message);
}

/** Relee ahora en el ERP el costo de los egresos grabados en la conexión activa y trae los cambios. */
export async function checkCostsNow() {
  const { supabase: db, membership, connectionId } = await requireCompany();
  if (membership.role !== "admin") redirect("/bodega");
  const r = await checkErpCosts(db, membership.company_id, { force: true, connectionId });
  revalidatePath("/bodega");
  revalidatePath("/diarios");
  go(r.ok ? "ok" : "error", [r.message, ...r.avisos.slice(0, 3)].join(". "));
}
