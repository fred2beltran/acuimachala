"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";
import { isSource, monthRange, sourceDoc } from "@/lib/diarios";
import { astoSettings, batchSources, sendEntries, sendJournal, voidJournal } from "@/lib/diarios-erp";

const MISSING = "Falta ejecutar las migraciones 0023_cuentas_contables_producto.sql y 0024_diarios_por_movimiento.sql en Supabase.";

async function admin() {
  const ctx = await requireCompany();
  if (ctx.membership.role !== "admin") redirect("/");
  return { db: ctx.supabase, cid: ctx.membership.company_id, uid: ctx.user.id, connectionId: ctx.connectionId };
}
/** Vuelve a Diarios con el resultado; `en` = el diario o movimiento donde se pulsó, para mostrarlo ahí. */
const go = (periodo: string, key: "ok" | "error", msg: string, en?: FormDataEntryValue | null): never => {
  const donde = typeof en === "string" && /^[a-z0-9_-]{1,80}$/i.test(en) ? `&en=${en}` : "";
  return redirect(`/diarios?periodo=${periodo}&${key}=${encodeURIComponent(msg)}${donde}&t=${Date.now().toString(36)}`);
};
const errMsg = (e: { code?: string; message: string }) =>
  ["42P01", "PGRST205", "PGRST202", "42883"].includes(e.code ?? "") ? MISSING
    : e.code === "42501" ? "Solo la administración puede generar diarios." : e.message;

/** Arma o vuelve a armar los diarios del mes de la conexión activa que aún no se exportaron. */
export async function rebuildEntries(f: FormData) {
  const { db, cid, connectionId } = await admin();
  const r = monthRange(String(f.get("periodo") ?? ""));
  const args = connectionId ? { cid, d1: r.from, d2: r.to, p_connection: connectionId } : { cid, d1: r.from, d2: r.to };
  const { data, error } = await db.rpc("accounting_rebuild", args);
  if (error) go(r.month, "error", errMsg(error));
  revalidatePath("/diarios");
  go(r.month, "ok", `Diarios actualizados: ${data ?? 0} movimientos revisados`);
}

/** Marca como exportado el diario listo de la conexión activa de un tipo de movimiento del mes. */
export async function markExported(f: FormData) {
  const { db, cid, connectionId } = await admin();
  const r = monthRange(String(f.get("periodo") ?? ""));
  const tipo = f.get("tipo");
  let q = db.from("accounting_entries").update({ exported_at: new Date().toISOString() })
    .eq("company_id", cid).eq("status", "listo").is("exported_at", null).gte("date", r.from).lte("date", r.to);
  if (connectionId) q = q.eq("connection_id", connectionId);
  if (isSource(tipo)) q = q.eq("source", tipo);
  const { data, error } = await q.select("id");
  if (error) go(r.month, "error", errMsg(error));
  revalidatePath("/diarios");
  const n = data?.length ?? 0;
  go(r.month, "ok", isSource(tipo)
    ? `${sourceDoc(r.month, tipo)} marcado como exportado (${n} ${n === 1 ? "movimiento" : "movimientos"})`
    : `${n} movimientos marcados como exportados`);
}

/** Envía al ERP el diario en lote de un tipo de movimiento del mes de la conexión activa. */
export async function sendToErp(f: FormData) {
  const { db, cid, uid, connectionId } = await admin();
  const r = monthRange(String(f.get("periodo") ?? ""));
  const tipo = f.get("tipo");
  if (!isSource(tipo)) go(r.month, "error", "Tipo de diario desconocido", f.get("en"));
  const { data: me } = await db.from("memberships").select("cedula").eq("company_id", cid).eq("user_id", uid).maybeSingle();
  const res = await sendJournal(db, cid, {
    month: r.month, source: tipo as Parameters<typeof sendJournal>[2]["source"], preview: f.get("vista_previa") === "1",
    cedula: (me as { cedula?: string | null } | null)?.cedula ?? null, connectionId,
  });
  revalidatePath("/diarios");
  go(r.month, res.ok ? "ok" : "error", res.message, f.get("en"));
}

/** Diarios de un movimiento: envía al ERP los pendientes de la conexión activa. */
export async function sendEntriesToErp(f: FormData) {
  const { db, cid, uid, connectionId } = await admin();
  const r = monthRange(String(f.get("periodo") ?? ""));
  const tipo = f.get("tipo");
  const entry = String(f.get("entry") ?? "") || undefined;
  const { data: me } = await db.from("memberships").select("cedula").eq("company_id", cid).eq("user_id", uid).maybeSingle();
  const res = await sendEntries(db, cid, {
    source: isSource(tipo) ? tipo : undefined, month: r.month, entryId: entry, preview: f.get("vista_previa") === "1",
    cedula: (me as { cedula?: string | null } | null)?.cedula ?? null, connectionId,
  });
  revalidatePath("/diarios");
  go(r.month, res.ok ? "ok" : "error", res.message, f.get("en"));
}

/** Anula en el ERP un asiento de la conexión activa. */
export async function voidErpJournal(f: FormData) {
  const { db, cid, uid, connectionId } = await admin();
  const r = monthRange(String(f.get("periodo") ?? ""));
  const { data: me } = await db.from("memberships").select("cedula").eq("company_id", cid).eq("user_id", uid).maybeSingle();
  const res = await voidJournal(db, cid, {
    journalId: String(f.get("asiento") ?? ""), preview: f.get("vista_previa") === "1",
    cedula: (me as { cedula?: string | null } | null)?.cedula ?? null, connectionId,
  });
  revalidatePath("/diarios");
  go(r.month, res.ok ? "ok" : "error", res.message, f.get("en"));
}

/** «Enviar pendientes al ERP» del listado para la conexión activa. */
export async function sendAllToErp(f: FormData) {
  const { db, cid, uid, connectionId } = await admin();
  const r = monthRange(String(f.get("periodo") ?? ""));
  const preview = f.get("vista_previa") === "1";
  const { data: me } = await db.from("memberships").select("cedula").eq("company_id", cid).eq("user_id", uid).maybeSingle();
  const cedula = (me as { cedula?: string | null } | null)?.cedula ?? null;
  const msgs: string[] = [];
  let ok = true;
  for (const source of batchSources(await astoSettings(db, cid, connectionId))) {
    let q = db.from("accounting_entries").select("id", { count: "exact", head: true }).eq("company_id", cid).eq("source", source)
      .gte("date", r.from).lte("date", r.to).is("exported_at", null).neq("status", "anulado");
    if (connectionId) q = q.eq("connection_id", connectionId);
    const { count } = await q;
    if (!count) continue;
    const res = await sendJournal(db, cid, { month: r.month, source, preview, cedula, connectionId });
    ok &&= res.ok;
    msgs.push(res.message);
  }
  const res = await sendEntries(db, cid, { month: r.month, preview, cedula, connectionId });
  if (res.enviados || res.errores || !res.ok || msgs.length === 0) { ok &&= res.ok; msgs.push(res.message); }
  revalidatePath("/diarios");
  go(r.month, ok ? "ok" : "error", msgs.join(". "), f.get("en"));
}
