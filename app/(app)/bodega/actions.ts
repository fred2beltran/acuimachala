"use server";
// Descargo de bodega (alimento e insumos): borrador, confirmar (con stock del ERP leído en ese momento), anular,
// contabilizar y consultar stock. Las reglas finales las aplica la base (migración 0018).
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { requireCompany } from "@/lib/data";
import { toPayload, type IssueHeader, type IssueLine, type StockItem } from "@/lib/bodega";
import { loadWarehouseStock } from "@/lib/inventario-erp";
import { pushAfterSave, syncIssues, voidInErp } from "@/lib/descargos-erp";
import { pushEntriesAfterSave } from "@/lib/diarios-erp";

export type SaveResult = { ok: true; id: string; doc_number: number; saved_at: string } | { ok: false; message: string };
export type ConfirmResult = { ok: true; id: string; doc_number: number; lines: number } | { ok: false; message: string; id?: string; doc_number?: number; items?: StockItem[] };
export type StockResult = { ok: true; items: StockItem[]; at: string } | { ok: false; message: string };

const dbMessage = (e: { code?: string; message: string }) =>
  e.code === "PGRST202" || e.code === "42883" || e.code === "42P01" ? "Falta ejecutar la migración 0018_descargo_alimento.sql en Supabase" : e.message;

async function save(
  id: string | null,
  header: IssueHeader,
  lines: IssueLine[],
  clientId?: string | null,
  expectedConnectionId?: string | null,
): Promise<SaveResult> {
  const { supabase, membership, connectionId } = await requireCompany();
  if (expectedConnectionId && connectionId && expectedConnectionId !== connectionId) {
    return { ok: false, message: "Firewall ERP: este descargo fue capturado en otra conexión. Cambia a su conexión para enviarlo." };
  }
  const { data, error } = await supabase.rpc("save_feed_issue", {
    p: toPayload(id, membership.company_id, header, lines, clientId, connectionId),
  });
  if (error) return { ok: false, message: dbMessage(error) };
  const d = data as { id: string; doc_number: number; saved_at: string };
  return { ok: true, id: d.id, doc_number: d.doc_number, saved_at: d.saved_at };
}

/** Guardar borrador (Ctrl+S y autoguardado): no toca el stock. */
export async function saveIssueAction(id: string | null, header: IssueHeader, lines: IssueLine[], clientId?: string | null): Promise<SaveResult> {
  return save(id, header, lines, clientId);
}

/** Stock de la bodega, tal como lo da el ERP de la conexión activa. */
export async function stockAction(warehouseId: string): Promise<StockResult> {
  const { supabase, membership, connectionId } = await requireCompany();
  if (!warehouseId) return { ok: false, message: "Elige la bodega" };
  const r = await loadWarehouseStock(supabase, membership.company_id, warehouseId, undefined, connectionId);
  return r.ok ? { ok: true, items: r.items, at: new Date().toISOString() } : { ok: false, message: r.message };
}

export async function confirmIssueAction(
  id: string | null,
  header: IssueHeader,
  lines: IssueLine[],
  clientId?: string | null,
  expectedConnectionId?: string | null,
): Promise<ConfirmResult> {
  // Un error inesperado vuelve con su motivo: el teléfono no debe confundirlo con falta de señal.
  try {
    return await confirmIssue(id, header, lines, clientId, expectedConnectionId);
  } catch (e) {
    if (String((e as { digest?: string })?.digest ?? "").startsWith("NEXT_REDIRECT")) throw e;
    console.error("confirmIssueAction", e);
    return { ok: false, message: `El servidor no pudo grabar: ${e instanceof Error ? e.message : String(e)}. El descargo no se grabó; vuelve a intentar.` };
  }
}

async function confirmIssue(
  id: string | null,
  header: IssueHeader,
  lines: IssueLine[],
  clientId?: string | null,
  expectedConnectionId?: string | null,
): Promise<ConfirmResult> {
  const { supabase, membership, user, connectionId } = await requireCompany();
  if (expectedConnectionId && connectionId && expectedConnectionId !== connectionId) {
    return { ok: false, message: "Firewall ERP: este descargo fue capturado en otra conexión. Cambia a esa conexión para grabarlo." };
  }
  // Descargo hecho sin señal que ya llegó en un envío anterior (se cortó antes de la respuesta): no se graba dos veces.
  if (!id && clientId) {
    const prev = await supabase.from("feed_issues").select("id, doc_number, status").eq("id", clientId).eq("company_id", membership.company_id).maybeSingle();
    if (prev.data && prev.data.status !== "borrador") return { ok: true, id: prev.data.id, doc_number: prev.data.doc_number, lines: lines.filter((l) => l.item_code).length };
  }
  const codes = [...new Set(lines.filter((l) => l.item_code).map((l) => l.item_code))];
  const stock = header.warehouse_id ? await loadWarehouseStock(supabase, membership.company_id, header.warehouse_id, codes, connectionId) : null;
  // El costo es el promedio del ERP en este momento (si el ERP no lo da, queda el escrito).
  const cost = new Map((stock?.ok ? stock.items : []).filter((i) => i.unitCost != null).map((i) => [i.code, String(i.unitCost)]));
  const saved = await save(id, header, lines.map((l) => (cost.has(l.item_code) ? { ...l, unit_cost: cost.get(l.item_code)! } : l)), clientId, expectedConnectionId);
  if (!saved.ok) return saved;
  if (!stock) return { ok: false, message: "Elige la bodega", id: saved.id, doc_number: saved.doc_number };
  if (!stock.ok) return { ok: false, message: `Se guardó como borrador, pero no se pudo leer el stock del ERP: ${stock.message}`, id: saved.id, doc_number: saved.doc_number };
  const snapshot = Object.fromEntries(stock.items.filter((i) => i.erpStock != null).map((i) => [i.code, i.erpStock]));
  const { data, error } = await supabase.rpc("confirm_feed_issue", { p_id: saved.id, p_stock: snapshot });
  revalidatePath("/bodega");
  if (error) return { ok: false, message: dbMessage(error), id: saved.id, doc_number: saved.doc_number, items: stock.items };
  const d = data as { id: string; doc_number: number; lines: number };
  revalidatePath("/registrar");
  const cid = membership.company_id;
  const connId = connectionId;
  // Integración en línea (Ajustes › ERP): tras el egreso, su asiento. En lote (por defecto) no hace nada aquí.
  after(async () => {
    await pushAfterSave(supabase, cid, { issueId: d.id }, connId);
    await pushEntriesAfterSave(supabase, cid, user.id, { source: "descargo", sourceId: d.id, connectionId: connId });
  });
  return { ok: true, ...d };
}

const back = (id: string, kind: "ok" | "error", msg: string): never => redirect(`/bodega/descargo/${id}?${kind}=${encodeURIComponent(msg)}`);

export async function voidIssueAction(f: FormData) {
  const { supabase, membership, user, connectionId } = await requireCompany();
  const id = String(f.get("id") ?? "");
  const reason = String(f.get("reason") ?? "");
  const { data: me } = await supabase.from("memberships").select("cedula").eq("company_id", membership.company_id).eq("user_id", user.id).maybeSingle();
  const erp = await voidInErp(supabase, membership.company_id, id, reason, fetch, (me as { cedula?: string | null } | null)?.cedula ?? null, connectionId);
  if (erp) back(id, "error", erp);
  const { error } = await supabase.rpc("void_feed_issue", { p_id: id, p_reason: reason });
  if (error) back(id, "error", dbMessage(error));
  revalidatePath("/bodega");
  back(id, "ok", "Descargo anulado");
}

export async function postIssueAction(f: FormData) {
  const { supabase } = await requireCompany();
  const id = String(f.get("id") ?? "");
  const { error } = await supabase.rpc("post_feed_issue", { p_id: id, p_erp_doc: String(f.get("erp_doc") ?? "") });
  if (error) back(id, "error", dbMessage(error));
  revalidatePath("/bodega");
  back(id, "ok", "Descargo contabilizado");
}

/** Administración: envía (o reintenta) este descargo al ERP de la conexión activa. */
export async function sendIssueToErpAction(f: FormData) {
  const { supabase, membership, user, connectionId } = await requireCompany();
  const id = String(f.get("id") ?? "");
  if (membership.role !== "admin") back(id, "error", "Solo la administración puede enviar al ERP");
  const { data: me } = await supabase.from("memberships").select("cedula").eq("company_id", membership.company_id).eq("user_id", user.id).maybeSingle();
  const { data: sync } = await supabase.from("erp_inventory_sync").select("id").eq("issue_id", id).maybeSingle();
  if (!sync) back(id, "error", "Este descargo no está en la bitácora del ERP");
  const r = await syncIssues(supabase, membership.company_id, { syncId: sync!.id as string, cedula: (me as { cedula?: string | null } | null)?.cedula ?? null, connectionId });
  revalidatePath("/bodega");
  back(id, r.ok ? "ok" : "error", r.resultados[0]?.mensaje ?? r.message);
}
