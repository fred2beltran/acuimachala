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
  return { db: ctx.supabase, cid: ctx.membership.company_id, uid: ctx.user.id };
}
/** Vuelve a Diarios con el resultado; `en` = el diario o movimiento donde se pulsó, para mostrarlo ahí. */
const go = (periodo: string, key: "ok" | "error", msg: string, en?: FormDataEntryValue | null): never => {
  const donde = typeof en === "string" && /^[a-z0-9_-]{1,80}$/i.test(en) ? `&en=${en}` : "";
  // t: cada resultado es nuevo aunque el texto se repita, así la página vuelve a ir hasta él.
  return redirect(`/diarios?periodo=${periodo}&${key}=${encodeURIComponent(msg)}${donde}&t=${Date.now().toString(36)}`);
};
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

/**
 * Envía al ERP (asiento en saeasto + saedasi) el diario de un tipo de movimiento del mes: los movimientos listos y sin
 * exportar. Con «vista previa» solo revisa en el ERP lo que se grabaría (cuentas, centros, periodo, número).
 */
export async function sendToErp(f: FormData) {
  const { db, cid, uid } = await admin();
  const r = monthRange(String(f.get("periodo") ?? ""));
  const tipo = f.get("tipo");
  if (!isSource(tipo)) go(r.month, "error", "Tipo de diario desconocido", f.get("en"));
  const { data: me } = await db.from("memberships").select("cedula").eq("company_id", cid).eq("user_id", uid).maybeSingle();
  const res = await sendJournal(db, cid, { month: r.month, source: tipo as Parameters<typeof sendJournal>[2]["source"], preview: f.get("vista_previa") === "1",
    cedula: (me as { cedula?: string | null } | null)?.cedula ?? null });
  revalidatePath("/diarios");
  go(r.month, res.ok ? "ok" : "error", res.message, f.get("en"));
}

/**
 * Diarios de un movimiento (siembra, cosecha, prorrateo…): envía al ERP, uno por asiento, los pendientes del tipo en el mes
 * o solo el movimiento elegido. Con «vista previa» solo revisa.
 */
export async function sendEntriesToErp(f: FormData) {
  const { db, cid, uid } = await admin();
  const r = monthRange(String(f.get("periodo") ?? ""));
  const tipo = f.get("tipo");
  const entry = String(f.get("entry") ?? "") || undefined;
  const { data: me } = await db.from("memberships").select("cedula").eq("company_id", cid).eq("user_id", uid).maybeSingle();
  const res = await sendEntries(db, cid, {
    source: isSource(tipo) ? tipo : undefined, month: r.month, entryId: entry, preview: f.get("vista_previa") === "1",
    cedula: (me as { cedula?: string | null } | null)?.cedula ?? null,
  });
  revalidatePath("/diarios");
  go(r.month, res.ok ? "ok" : "error", res.message, f.get("en"));
}

/** Anula en el ERP un asiento que grabó la app (o lo revisa, con vista previa). */
export async function voidErpJournal(f: FormData) {
  const { db, cid, uid } = await admin();
  const r = monthRange(String(f.get("periodo") ?? ""));
  const { data: me } = await db.from("memberships").select("cedula").eq("company_id", cid).eq("user_id", uid).maybeSingle();
  const res = await voidJournal(db, cid, { journalId: String(f.get("asiento") ?? ""), preview: f.get("vista_previa") === "1",
    cedula: (me as { cedula?: string | null } | null)?.cedula ?? null });
  revalidatePath("/diarios");
  go(r.month, res.ok ? "ok" : "error", res.message, f.get("en"));
}

/**
 * «Enviar pendientes al ERP» del listado: el diario por lote de cada tipo (descargo) que tenga movimientos sin enviar y,
 * luego, cada movimiento listo de los demás tipos, uno por asiento. Con «vista previa» solo revisa.
 */
export async function sendAllToErp(f: FormData) {
  const { db, cid, uid } = await admin();
  const r = monthRange(String(f.get("periodo") ?? ""));
  const preview = f.get("vista_previa") === "1";
  const { data: me } = await db.from("memberships").select("cedula").eq("company_id", cid).eq("user_id", uid).maybeSingle();
  const cedula = (me as { cedula?: string | null } | null)?.cedula ?? null;
  const msgs: string[] = [];
  let ok = true;
  for (const source of batchSources(await astoSettings(db, cid))) {
    const { count } = await db.from("accounting_entries").select("id", { count: "exact", head: true }).eq("company_id", cid).eq("source", source)
      .gte("date", r.from).lte("date", r.to).is("exported_at", null).neq("status", "anulado");
    if (!count) continue;
    const res = await sendJournal(db, cid, { month: r.month, source, preview, cedula });
    ok &&= res.ok;
    msgs.push(res.message);
  }
  const res = await sendEntries(db, cid, { month: r.month, preview, cedula });
  if (res.enviados || res.errores || !res.ok || msgs.length === 0) { ok &&= res.ok; msgs.push(res.message); }
  revalidatePath("/diarios");
  go(r.month, ok ? "ok" : "error", msgs.join(". "), f.get("en"));
}
