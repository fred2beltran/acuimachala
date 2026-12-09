"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";
import { syncIssues } from "@/lib/descargos-erp";

const go = (key: "ok" | "error", msg: string): never => redirect(`/bodega/erp?${key}=${encodeURIComponent(msg)}`);

/** Envía ahora lo pendiente (y reintenta lo que dio error), uno por uno. Solo escribe si el envío está activo. */
export async function sendPendingMoves(f: FormData) {
  const { supabase: db, membership, user } = await requireCompany();
  if (membership.role !== "admin") redirect("/bodega");
  const syncId = String(f.get("sync_id") ?? "") || undefined;
  const { data: me } = await db.from("memberships").select("cedula").eq("company_id", membership.company_id).eq("user_id", user.id).maybeSingle();
  const r = await syncIssues(db, membership.company_id, { syncId, cedula: (me as { cedula?: string | null } | null)?.cedula ?? null });
  revalidatePath("/bodega");
  go(r.ok ? "ok" : "error", syncId && r.resultados[0] ? `${r.resultados[0].documento}: ${r.resultados[0].mensaje}` : r.message);
}
