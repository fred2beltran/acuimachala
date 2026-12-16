"use server";
// Transferencias biológicas pre-criadero → piscina: la base reparte el costo, hace el asiento y cierra el lote (0034).
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { pushEntriesAfterSave } from "@/lib/diarios-erp";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";
import { dayIn } from "@/lib/acciones";
import { checkTransfer, toPayload, transferLabel, type Basis, type TransferLine } from "@/lib/transferencias";

const back = (q: Record<string, string>) => `/transferencias?${new URLSearchParams(q).toString()}`;

function friendly(e: { code?: string; message: string }) {
  if (e.code === "42883" || e.code === "PGRST202" || e.code === "42P01") return "Falta ejecutar la migración 0034_precriaderos_transferencias.sql en Supabase.";
  if (e.code === "42501") return "Solo la administración registra o anula transferencias.";
  return e.message;
}

function refresh() {
  revalidatePath("/transferencias");
  revalidatePath("/piscinas");
  revalidatePath("/corridas");
  revalidatePath("/costos", "layout");
  revalidatePath("/");
}

export async function createTransfer(f: FormData) {
  const { supabase, membership, user, connectionId, connectionCode } = await requireCompany();
  if (membership.role !== "admin") redirect(back({ error: "Solo la administración registra transferencias." }));
  let lines: TransferLine[] = [];
  try { lines = JSON.parse(String(f.get("lines") ?? "[]")); } catch { lines = []; }
  const basis: Basis = f.get("basis") === "libras" ? "libras" : "juveniles";
  const date = String(f.get("date") ?? "");
  const keep = { nueva: "1", ...(f.get("farm_id") ? { cam: String(f.get("farm_id")) } : {}) };
  const fin = f.get("is_final");
  const isFinal = fin === "true" ? true : fin === "false" ? false : null;
  const errors = checkTransfer({ date, basis, lines, isFinal }, dayIn());
  if (errors.length) redirect(back({ ...keep, error: errors.join(" · ") }));
  const { data, error } = await supabase.rpc("bio_transfer_create", {
    p: { company_id: membership.company_id, connection_id: connectionId, date, basis, is_final: isFinal, notes: String(f.get("notes") ?? ""), lines: toPayload(lines) },
  });
  if (error) redirect(back({ ...keep, error: friendly(error) }));
  const r = data as { id: string; doc_number: number };
  // Integración en línea (Configuración ERP › Diarios y cuentas): su asiento va al ERP de la conexión activa.
  after(() => pushEntriesAfterSave(supabase, membership.company_id, user.id, { source: "transferencia", sourceId: r.id, connectionId }));
  refresh();
  redirect(back({ ver: r.id, ok: `Transferencia ${transferLabel(r.doc_number, connectionCode)} registrada` }));
}

export async function voidTransfer(f: FormData) {
  const { supabase, membership } = await requireCompany();
  const id = String(f.get("id") ?? "");
  if (membership.role !== "admin") redirect(back({ ver: id, error: "Solo la administración anula transferencias." }));
  const { error } = await supabase.rpc("bio_transfer_void", { tid: id, reason: String(f.get("reason") ?? "") });
  if (error) redirect(back({ ver: id, error: friendly(error) }));
  refresh();
  redirect(back({ ver: id, ok: "Transferencia anulada" }));
}
