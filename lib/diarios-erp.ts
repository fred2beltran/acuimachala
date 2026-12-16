// Diarios contables de la app → asiento del ERP (saeasto + saedasi, migración 0063, agente 1.11). Corre solo en el servidor.
// Un envío = los movimientos listos y sin exportar de un tipo en un mes, sumados por cuenta y centro (consolidateMonth),
// con la conexión de Bodega › Ajustes (agente o directa) y las consultas fijas de agente/asientos.mjs.
import { anularAsiento, anularParams, asientoParams, consultaParams, consultarAsientos, grabarAsiento } from "@/agente/asientos.mjs";
import type { InfoAsiento, PedidoAsiento, RespuestaConsulta, ResultadoAnular, ResultadoAsiento } from "@/agente/asientos.mjs";
import { callErp, type InvMode } from "./descargos-erp";
import { consolidateMonth, monthRange, sourceDoc, SOURCES, type ConsolidatedLine, type MonthLine, type Source } from "./diarios";
import { assertBatchConnectionMatch, assertConnectionMatch, isErpFirewallError } from "./erp-firewall";
import { inventoryConnection } from "./inventario-erp";
import type { supabaseServer } from "./supabase/server";

type Db = Awaited<ReturnType<typeof supabaseServer>>;

export const ASTO_MODE_LABEL: Record<InvMode, string> = {
  apagado: "Apagado (los diarios se exportan en Excel)",
  vista_previa: "Vista previa (no escribe en el ERP)",
  activo: "Activo (botón «Enviar al ERP» en Diarios)",
};

/**
 * Integración de cada tipo de movimiento (Freddy, 2026-12-15, tabla en Ajustes › Diarios en el ERP):
 *  - «linea»: el movimiento de inventario y su asiento contable se integran al mismo tiempo (un asiento por movimiento,
 *    al registrarlo).
 *  - «lote»: al registrar solo va el movimiento de inventario; la parte contable la integra el usuario al cerrar el
 *    periodo o cuando lo requiera (un asiento por tipo y mes, «Enviar al ERP» en Diarios).
 * Por defecto, como se acordó antes: descargos de bodega en lote, todo lo demás en línea.
 */
export type Integracion = "linea" | "lote";
export const INTEGRACION_LABEL: Record<Integracion, string> = {
  linea: "En línea (inventario y contabilidad al registrar)",
  lote: "En lote (contabilidad al cerrar el periodo o a pedido)",
};
export const DEFAULT_INTEGRACION: Record<Source, Integracion> = {
  descargo: "lote", siembra: "linea", cosecha: "linea", transferencia: "linea", prorrateo: "linea", valor_razonable: "linea", ajuste_corrida: "linea",
};
/** ¿El tipo va en lote? Sin ajustes, lo de DEFAULT_INTEGRACION. */
export const isBatch = (s: Source, cfg?: { integracion: Record<Source, Integracion> } | null) =>
  (cfg?.integracion ?? DEFAULT_INTEGRACION)[s] === "lote";
/** Tipos que van en lote según los ajustes. */
export const batchSources = (cfg?: { integracion: Record<Source, Integracion> } | null) =>
  (Object.keys(SOURCES) as Source[]).filter((s) => isBatch(s, cfg));

/** Tipo de diario del ERP (saetidu) por tipo de movimiento (Freddy, 2026-12-15): ingresos 009, egresos 010; lo demás 051. */
export const DEFAULT_TIDU: Record<Source, string> = {
  descargo: "010", siembra: "010", cosecha: "009", transferencia: "051", prorrateo: "051", valor_razonable: "051", ajuste_corrida: "051",
};

export type AstoSettings = { mode: InvMode; tidu: Record<Source, string>; estado: string; integracion: Record<Source, Integracion> };

/** Solo valores válidos; lo que falte, por defecto. */
export function integracionDe(v: unknown): Record<Source, Integracion> {
  const out = { ...DEFAULT_INTEGRACION };
  if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) if (Object.hasOwn(SOURCES, k) && (x === "linea" || x === "lote")) out[k as Source] = x;
  return out;
}

/** Modo, tipos de diario, estado del asiento e integración por conexión (null si falta la migración 0063). */
export async function astoSettings(db: Db, companyId: string, connectionId?: string | null): Promise<AstoSettings | null> {
  if (connectionId) {
    const res = await db
      .from("erp_connection_settings")
      .select("erp_asto_mode, erp_asto_tidu, erp_asto_estado, erp_asto_integracion")
      .eq("company_id", companyId)
      .eq("connection_id", connectionId)
      .maybeSingle();
    if (!res.error) {
      const d = (res.data ?? {}) as { erp_asto_mode?: InvMode; erp_asto_tidu?: Record<string, string> | null; erp_asto_estado?: string; erp_asto_integracion?: unknown };
      return {
        mode: d.erp_asto_mode ?? "vista_previa",
        tidu: { ...DEFAULT_TIDU, ...(d.erp_asto_tidu ?? {}) },
        estado: d.erp_asto_estado ?? "MY",
        integracion: integracionDe(d.erp_asto_integracion),
      };
    }
  }
  const q = (cols: string) => db.from("inventory_settings").select(cols).eq("company_id", companyId).maybeSingle();
  let { data, error } = await q("erp_asto_mode, erp_asto_tidu, erp_asto_estado, erp_asto_integracion");
  if (error && ["42703", "PGRST204"].includes(error.code ?? "")) ({ data, error } = await q("erp_asto_mode, erp_asto_tidu, erp_asto_estado"));
  if (error) return null;
  const d = (data ?? {}) as { erp_asto_mode?: InvMode; erp_asto_tidu?: Record<string, string> | null; erp_asto_estado?: string; erp_asto_integracion?: unknown };
  return {
    mode: d.erp_asto_mode ?? "vista_previa", tidu: { ...DEFAULT_TIDU, ...(d.erp_asto_tidu ?? {}) }, estado: d.erp_asto_estado ?? "MY",
    integracion: integracionDe(d.erp_asto_integracion),
  };
}

/** Referencia del asiento en el ERP (al inicio de asto_det_asto): evita grabar dos veces el mismo diario. */
export function journalReference(month: string, source: Source, part: number): string {
  return `ACUIMACHALA DIARIO ${source.toUpperCase().replace(/_/g, " ")} ${month}${part > 1 ? ` P${part}` : ""}`;
}
/**
 * Referencia del diario de un movimiento: su documento y SIEMPRE su id. El documento solo no es único (dos camaroneras
 * tienen «Siembra PISCINA 01»): con él, la 2.ª siembra se tomó por la 1.ª y quedó con su asiento (Freddy, 2026-12-15).
 */
export function entryReference(source: Source, doc: string | null, id: string): string {
  const d = (doc ?? "").replace(/\s+/g, " ").replace(/\|/g, "/").trim().slice(0, 40);
  return `ACUIMACHALA ${source.toUpperCase().replace(/_/g, " ")} ${d ? `${d} ` : ""}#${id}`;
}

/** Pedido para el agente a partir de las líneas del diario. Devuelve el texto del error o el pedido validado. */
export function toPedidoAsiento(
  conn: { erp_company: string | number | null; erp_branch: string | number | null }, s: AstoSettings,
  j: { month: string; source: Source; part: number; lines: ConsolidatedLine[]; cedula: string | null; preview: boolean;
       entry?: { id: string; date: string; doc: string | null; description: string | null }; comprobantes?: Comprobante[] },
): string | PedidoAsiento {
  const sinCuenta = j.lines.filter((l) => !l.account_code);
  if (sinCuenta.length) return "Hay líneas sin cuenta contable: configúralas en Cuentas contables y actualiza los diarios del mes";
  const e = j.entry;
  const doc = e
    ? [SOURCES[j.source], e.doc, e.description].filter(Boolean).join(" · ").slice(0, 200)
    : sourceDoc(j.month, j.source) + (j.part > 1 ? ` (parte ${j.part})` : "");
  return asientoParams({
    empresa: conn.erp_company, sucursal: conn.erp_branch, modo: j.preview ? "vista_previa" : "activo",
    tidu: s.tidu[j.source], estado: s.estado, referencia: e ? entryReference(j.source, e.doc, e.id) : journalReference(j.month, j.source, j.part),
    fecha: e ? e.date : monthRange(j.month).to, cedula: j.cedula ?? "", detalle: `${doc} · Acuimachala`,
    transaccion: j.comprobantes?.[0]?.transaccion ?? null, comprobantes: j.comprobantes ?? [],
    documento: e ? e.doc : `${j.source.slice(0, 3).toUpperCase()} ${j.month}${j.part > 1 ? ` P${j.part}` : ""}`,
    lineas: j.lines.map((l) => ({ cuenta: l.account_code, nombre: l.account_name, centro: l.cost_center_code, debe: l.debit, haber: l.credit, detalle: doc })),
  });
}

type Comprobante = { transaccion: string; num_comp: number };
const SYNC_COLUMN: Partial<Record<Source, "issue_id" | "cycle_id" | "harvest_id">> = { descargo: "issue_id", siembra: "cycle_id", cosecha: "harvest_id" };

/**
 * Egresos e ingresos de inventario que ya están en el ERP (bitácora erp_inventory_sync) para los movimientos del diario:
 * el asiento los deja mayorizados en el ERP, como hace el ERP al contabilizar (minv_est_minv 'M', minv_comp_cont).
 */
export async function inventoryComprobantes(
  db: Db,
  companyId: string,
  source: Source,
  sourceIds: string[],
  connectionId?: string | null,
): Promise<{ comprobantes: Comprobante[]; pendientes: number }> {
  const col = SYNC_COLUMN[source];
  const out = { comprobantes: [] as Comprobante[], pendientes: 0 };
  if (!col || sourceIds.length === 0) return out;
  for (let i = 0; i < sourceIds.length; i += 150) {
    let q = db
      .from("erp_inventory_sync")
      .select("status, erp_tran, erp_num_comp, erp_voided_at")
      .eq("company_id", companyId)
      .in(col, sourceIds.slice(i, i + 150));
    if (connectionId) q = q.eq("connection_id", connectionId);
    const { data } = await q;
    for (const r of (data ?? []) as { status: string; erp_tran: string | null; erp_num_comp: number | null; erp_voided_at: string | null }[]) {
      if (r.status === "pendiente" || r.status === "error") out.pendientes++;
      else if (["enviado", "existia"].includes(r.status) && !r.erp_voided_at && r.erp_tran && r.erp_num_comp)
        out.comprobantes.push({ transaccion: r.erp_tran, num_comp: Number(r.erp_num_comp) });
    }
  }
  return out;
}
const PEND_INV = (n: number) => `${n === 1 ? "su movimiento de inventario aún no entra" : `${n} movimientos de inventario aún no entran`} al ERP (Bodega › En el ERP): envíalos primero`;

const OLD_AGENT = "El agente es de una versión anterior: actualízalo a la 1.11 (agente/actualizar.ps1) para enviar diarios al ERP";

export type JournalSend = { ok: boolean; preview: boolean; estado?: ResultadoAsiento["estado"]; codigo?: string | null; message: string };

/**
 * Envía al ERP el diario de un tipo de movimiento en un mes: solo los movimientos listos y aún sin exportar
 * de la conexión indicada. Protegido por Firewall Lógico ERP.
 */
export async function sendJournal(
  db: Db,
  companyId: string,
  j: { month: string; source: Source; preview?: boolean; cedula: string | null; connectionId?: string | null },
  fetchImpl: typeof fetch = fetch,
): Promise<JournalSend> {
  const connOpt = j.connectionId ?? null;
  const s = await astoSettings(db, companyId, connOpt);
  const preview = !!j.preview || s?.mode !== "activo";
  const doc = sourceDoc(j.month, j.source);
  if (!s) return { ok: false, preview, message: "Falta ejecutar la migración 0063_diarios_erp.sql en Supabase" };
  if (s.mode === "apagado") return { ok: false, preview, message: "El envío de diarios al ERP está apagado (Ajustes › ERP)" };
  if (!Object.hasOwn(SOURCES, j.source)) return { ok: false, preview, message: "Tipo de diario desconocido" };
  if (!isBatch(j.source, s)) return { ok: false, preview, message: `${doc}: este tipo se integra en línea, un asiento por movimiento («Enviar pendientes al ERP»)` };

  const r = monthRange(j.month);
  let eq = db
    .from("accounting_entries")
    .select("id, status, source_id, connection_id")
    .eq("company_id", companyId)
    .eq("source", j.source)
    .gte("date", r.from)
    .lte("date", r.to)
    .is("exported_at", null)
    .neq("status", "anulado");
  if (connOpt) eq = eq.eq("connection_id", connOpt);
  const { data: rows, error } = await eq.range(0, 9999);
  if (error) return { ok: false, preview, message: error.message };
  const all = (rows ?? []) as { id: string; status: string; source_id: string; connection_id?: string | null }[];
  const faltan = all.filter((e) => e.status !== "listo").length;
  if (faltan) return { ok: false, preview, message: `${doc}: ${faltan} ${faltan === 1 ? "movimiento no tiene" : "movimientos no tienen"} cuentas completas. Configúralas en Cuentas contables y actualiza los diarios del mes` };
  const ids = new Set(all.map((e) => e.id));
  if (ids.size === 0) return { ok: false, preview, message: `${doc}: no hay movimientos pendientes de enviar` };

  let lq = db
    .from("accounting_entry_lines")
    .select("entry_id, account_code, account_name, cost_center_code, debit, credit, accounting_entries!inner(source, status, exported_at, date)")
    .eq("company_id", companyId)
    .eq("accounting_entries.source", j.source)
    .eq("accounting_entries.status", "listo")
    .is("accounting_entries.exported_at", null)
    .gte("accounting_entries.date", r.from)
    .lte("accounting_entries.date", r.to);
  if (connOpt) lq = lq.eq("connection_id", connOpt);
  const lr = await lq.range(0, 99999);
  if (lr.error) return { ok: false, preview, message: lr.error.message };
  const lines = consolidateMonth(((lr.data ?? []) as unknown as (MonthLine & { entry_id: string })[]).filter((l) => ids.has(l.entry_id)));

  const { conn, error: connErr } = await inventoryConnection(db, companyId, connOpt);
  if (!conn) return { ok: false, preview, message: connErr ?? "Elige la conexión del ERP en Ajustes › ERP" };

  const targetConnId = conn.connection_id ?? connOpt;
  if (connOpt || conn.connection_id || all.some((e) => e.connection_id)) {
    try {
      await assertBatchConnectionMatch(
        {
          db,
          companyId,
          module: "diarios_erp",
          action: "sendJournal",
          entityType: "accounting_entries",
          targetConnectionId: targetConnId,
          activeConnectionId: connOpt,
          details: { month: j.month, source: j.source },
        },
        all,
      );
    } catch (e) {
      return { ok: false, preview, message: isErpFirewallError(e) ? e.message : String(e) };
    }
  }

  const partArgs = connOpt
    ? { p_company: companyId, p_month: j.month, p_source: j.source, p_connection: connOpt }
    : { p_company: companyId, p_month: j.month, p_source: j.source };
  const { data: next, error: partErr } = await db.rpc("erp_journal_next_part", partArgs);
  if (partErr) return { ok: false, preview, message: partErr.message };
  const part = Number(next) || 1;

  const inv = await inventoryComprobantes(db, companyId, j.source, all.map((e) => e.source_id), targetConnId);
  if (inv.pendientes && !preview) return { ok: false, preview, message: `${doc}: ${PEND_INV(inv.pendientes)}` };
  const comprobantes = inv.comprobantes;
  const pedido = toPedidoAsiento(conn, s, { month: j.month, source: j.source, part, lines, cedula: j.cedula, preview, comprobantes });
  if (typeof pedido === "string") return { ok: false, preview, message: `${doc}: ${pedido}` };
  const res = await callErp(conn, "/v1/asiento", pedido, (c) => grabarAsiento(c, pedido), fetchImpl, OLD_AGENT);
  if (!res.ok) return { ok: false, preview, message: `${doc}: ${res.message}` };
  const out = res.body as ResultadoAsiento;
  if (out.estado === "error") return { ok: false, preview, estado: out.estado, message: `${doc}: ${out.mensaje}` };
  if (out.estado === "se_enviaria") {
    return { ok: true, preview: true, estado: out.estado, codigo: out.codigo,
      message: `Vista previa del ${doc}: ${out.mensaje}. ${lines.length} líneas de ${ids.size} movimientos. No se escribió en el ERP` };
  }

  const recArgs = {
    p_company: companyId, p_month: j.month, p_source: j.source, p_part: part, p_referencia: pedido.referencia, p_tidu: pedido.tidu,
    p_code: out.codigo, p_status: out.estado, p_total: out.total, p_lines: lines.length, p_message: out.mensaje, p_entries: [...ids], p_info: out.info ?? null,
    ...(targetConnId ? { p_connection: targetConnId } : {}),
  };
  const { data: n, error: recErr } = await db.rpc("erp_journal_record", recArgs);
  if (recErr) return { ok: false, preview, estado: out.estado, codigo: out.codigo, message: `${doc}: ${out.mensaje}, pero la app no pudo marcarlo (${recErr.message}). Vuelve a enviarlo: el ERP no lo duplica` };
  return { ok: true, preview: false, estado: out.estado, codigo: out.codigo, message: `${doc}: ${out.mensaje} (${n ?? ids.size} movimientos marcados como exportados)` };
}

export type EntriesSend = { ok: boolean; preview: boolean; enviados: number; errores: number; message: string };

/**
 * Diarios de un movimiento (siembra, cosecha, prorrateo…): envía al ERP cada movimiento listo y sin exportar
 * de la conexión indicada, uno por asiento, protegido por Firewall Lógico ERP.
 */
export async function sendEntries(
  db: Db,
  companyId: string,
  f: { source?: Source; sourceId?: string; month?: string; entryId?: string; preview?: boolean; cedula: string | null; connectionId?: string | null },
  fetchImpl: typeof fetch = fetch,
): Promise<EntriesSend> {
  const connOpt = f.connectionId ?? null;
  const s = await astoSettings(db, companyId, connOpt);
  const preview = !!f.preview || s?.mode !== "activo";
  const base = { preview, enviados: 0, errores: 0 };
  if (!s) return { ...base, ok: false, message: "Falta ejecutar la migración 0063_diarios_erp.sql en Supabase" };
  if (s.mode === "apagado") return { ...base, ok: false, message: "El envío de diarios al ERP está apagado (Ajustes › ERP)" };

  const enLinea = (Object.keys(SOURCES) as Source[]).filter((x) => !isBatch(x, s));
  if (enLinea.length === 0 || (f.source && !enLinea.includes(f.source))) return { ...base, ok: true, message: "Ese tipo se integra en lote: usa «Enviar al ERP» de su diario del mes" };
  let q = db
    .from("accounting_entries")
    .select("id, source, source_id, date, doc, description, connection_id")
    .eq("company_id", companyId)
    .eq("status", "listo")
    .is("exported_at", null)
    .in("source", enLinea);
  if (connOpt) q = q.eq("connection_id", connOpt);
  if (f.entryId) q = q.eq("id", f.entryId);
  if (f.source) q = q.eq("source", f.source);
  if (f.sourceId) q = q.eq("source_id", f.sourceId);
  if (f.month) { const r = monthRange(f.month); q = q.gte("date", r.from).lte("date", r.to); }
  const { data, error } = await q.order("date").order("doc").range(0, 499);
  if (error) return { ...base, ok: false, message: error.message };
  const entries = ((data ?? []) as { id: string; source: Source; source_id: string; date: string; doc: string | null; description: string | null; connection_id?: string | null }[])
    .filter((e) => Object.hasOwn(SOURCES, e.source));
  if (entries.length === 0) return { ...base, ok: true, message: "No hay diarios de movimientos pendientes de enviar" };

  const { conn, error: connErr } = await inventoryConnection(db, companyId, connOpt);
  if (!conn) return { ...base, ok: false, message: connErr ?? "Elige la conexión del ERP en Ajustes › ERP" };
  const targetConnId = conn.connection_id ?? connOpt;

  const { data: lineRows, error: lErr } = await db.from("accounting_entry_lines")
    .select("entry_id, account_code, account_name, cost_center_code, debit, credit").in("entry_id", entries.map((e) => e.id)).range(0, 49999);
  if (lErr) return { ...base, ok: false, message: lErr.message };
  const byEntry = new Map<string, MonthLine[]>();
  for (const l of (lineRows ?? []) as (MonthLine & { entry_id: string })[]) byEntry.set(l.entry_id, [...(byEntry.get(l.entry_id) ?? []), l]);

  const fallas: string[] = [];
  const hechos: string[] = [];
  for (const e of entries) {
    const month = e.date.slice(0, 7);
    const name = [SOURCES[e.source], e.doc].filter(Boolean).join(" ");
    if (connOpt || conn.connection_id || e.connection_id) {
      try {
        await assertConnectionMatch({
          db,
          companyId,
          module: "diarios_erp",
          action: "sendEntries",
          entityType: "accounting_entries",
          entityId: e.id,
          recordConnectionId: e.connection_id,
          targetConnectionId: targetConnId,
          activeConnectionId: connOpt,
          details: { source: e.source, doc: e.doc },
        });
      } catch (fwErr) {
        fallas.push(`${name}: ${isErpFirewallError(fwErr) ? fwErr.message : String(fwErr)}`);
        continue;
      }
    }
    const lines = consolidateMonth(byEntry.get(e.id) ?? []);
    const inv = await inventoryComprobantes(db, companyId, e.source, [e.source_id], targetConnId);
    if (inv.pendientes && !preview) { fallas.push(`${name}: ${PEND_INV(inv.pendientes)}`); continue; }
    const comprobantes = inv.comprobantes;
    const pedido = toPedidoAsiento(conn, s, { month, source: e.source, part: 1, lines, cedula: f.cedula, preview, entry: e, comprobantes });
    if (typeof pedido === "string") { fallas.push(`${name}: ${pedido}`); continue; }
    const res = await callErp(conn, "/v1/asiento", pedido, (c) => grabarAsiento(c, pedido), fetchImpl, OLD_AGENT);
    if (!res.ok) { fallas.push(`${name}: ${res.message}`); if (res.message === OLD_AGENT) break; continue; }
    const out = res.body as ResultadoAsiento;
    if (out.estado === "error") { fallas.push(`${name}: ${out.mensaje}`); continue; }
    if (out.estado === "se_enviaria") { hechos.push(`${name} → ${out.codigo}`); continue; }
    const partArgs = targetConnId
      ? { p_company: companyId, p_month: month, p_source: e.source, p_connection: targetConnId }
      : { p_company: companyId, p_month: month, p_source: e.source };
    const { data: part } = await db.rpc("erp_journal_next_part", partArgs);
    const recArgs = {
      p_company: companyId, p_month: month, p_source: e.source, p_part: Number(part) || 1, p_referencia: pedido.referencia, p_tidu: pedido.tidu,
      p_code: out.codigo, p_status: out.estado, p_total: out.total, p_lines: lines.length, p_message: out.mensaje, p_entries: [e.id], p_info: out.info ?? null,
      ...(targetConnId ? { p_connection: targetConnId } : {}),
    };
    const { error: recErr } = await db.rpc("erp_journal_record", recArgs);
    if (recErr) fallas.push(`${name}: quedó en el ERP como ${out.codigo}, pero la app no pudo marcarlo (${recErr.message}); vuelve a enviarlo, no se duplica`);
    else hechos.push(`${name} → ${out.codigo}`);
  }
  const lista = (xs: string[]) => xs.slice(0, 5).join("; ") + (xs.length > 5 ? ` y ${xs.length - 5} más` : "");
  const parts = [
    hechos.length ? `${preview ? "Vista previa, se grabarían" : "Grabados en el ERP"} ${hechos.length}: ${lista(hechos)}` : "",
    fallas.length ? `No ${fallas.length === 1 ? "entró" : "entraron"} ${fallas.length}: ${lista(fallas)}` : "",
  ].filter(Boolean);
  return { ok: fallas.length === 0, preview, enviados: hechos.length, errores: fallas.length, message: parts.join(". ") + (preview && hechos.length ? ". No se escribió en el ERP" : "") };
}

/** Después de grabar un movimiento (siembra, cosecha, prorrateo): su diario va al ERP si el envío está activo. Nunca lanza. */
export async function pushEntriesAfterSave(
  db: Db,
  companyId: string,
  userId: string | null,
  f: { source: Source; sourceId?: string; connectionId?: string | null },
): Promise<EntriesSend | null> {
  try {
    const connOpt = f.connectionId ?? null;
    const s = await astoSettings(db, companyId, connOpt);
    if (s?.mode !== "activo" || isBatch(f.source, s)) return null;
    let cedula: string | null = null;
    if (userId) {
      const { data } = await db.from("memberships").select("cedula").eq("company_id", companyId).eq("user_id", userId).maybeSingle();
      cedula = (data as { cedula?: string | null } | null)?.cedula ?? null;
    }
    return await sendEntries(db, companyId, { source: f.source, sourceId: f.sourceId, cedula, connectionId: connOpt });
  } catch {
    return null;
  }
}

export type { InfoAsiento };
const OLD_AGENT_INFO = "El agente es de una versión anterior: actualízalo a la 1.12 (agente/actualizar.ps1) para consultar los asientos en el ERP";

/**
 * Consulta en vivo (solo lectura) cómo están en el ERP los asientos que grabó la app en la conexión indicada.
 */
export async function checkJournalsInErp(
  db: Db,
  companyId: string,
  codigos: string[],
  fetchImpl: typeof fetch = fetch,
  connectionId?: string | null,
): Promise<{ ok: true; asientos: Map<string, InfoAsiento | null> } | { ok: false; message: string }> {
  const list = [...new Set(codigos.filter(Boolean))].slice(0, 500);
  if (list.length === 0) return { ok: true, asientos: new Map() };
  const { conn, error } = await inventoryConnection(db, companyId, connectionId);
  if (!conn) return { ok: false, message: error ?? "Elige la conexión del ERP en Ajustes › ERP" };
  const targetConnId = conn.connection_id ?? connectionId ?? null;
  const pedido = consultaParams({ empresa: conn.erp_company, sucursal: conn.erp_branch, codigos: list });
  if (typeof pedido === "string") return { ok: false, message: pedido };
  const res = await callErp(conn, "/v1/asientos-estado", pedido, (c) => consultarAsientos(c, pedido), fetchImpl, OLD_AGENT_INFO);
  if (!res.ok) return res;
  const body = res.body as Extract<RespuestaConsulta, { ok: true }>;
  const out = new Map<string, InfoAsiento | null>();
  for (const a of body.asientos) {
    const info = "encontrado" in a ? null : a;
    out.set(a.codigo, info);
    const setArgs = targetConnId
      ? { p_company: companyId, p_code: a.codigo, p_info: info ?? { codigo: a.codigo, estado: "NE", estado_nombre: "No está en el ERP" }, p_connection: targetConnId }
      : { p_company: companyId, p_code: a.codigo, p_info: info ?? { codigo: a.codigo, estado: "NE", estado_nombre: "No está en el ERP" } };
    await db.rpc("erp_journal_set_info", setArgs);
  }
  return { ok: true, asientos: out };
}

const OLD_AGENT_VOID = "El agente es de una versión anterior: actualízalo a la 1.13 (agente/actualizar.ps1) para anular asientos en el ERP";

/**
 * Anula en el ERP un asiento que grabó la app (protegido por Firewall Lógico ERP).
 */
export async function voidJournal(
  db: Db,
  companyId: string,
  f: { journalId: string; preview?: boolean; cedula: string | null; connectionId?: string | null },
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; preview: boolean; message: string }> {
  const connOpt = f.connectionId ?? null;
  const s = await astoSettings(db, companyId, connOpt);
  const preview = !!f.preview || s?.mode !== "activo";
  if (!s) return { ok: false, preview, message: "Falta ejecutar la migración 0063_diarios_erp.sql en Supabase" };
  const { data: j, error } = await db
    .from("erp_journals")
    .select("id, asto_code, status, connection_id")
    .eq("company_id", companyId)
    .eq("id", f.journalId)
    .maybeSingle();
  if (error || !j) return { ok: false, preview, message: error?.message ?? "No se encontró el asiento" };
  const jr = j as { id: string; asto_code: string | null; status: string; connection_id?: string | null };
  if (jr.status === "anulado") return { ok: true, preview, message: `El asiento ${jr.asto_code} ya estaba anulado` };
  const effectiveConn = connOpt ?? jr.connection_id ?? null;
  const { conn, error: connErr } = await inventoryConnection(db, companyId, effectiveConn);
  if (!conn) return { ok: false, preview, message: connErr ?? "Elige la conexión del ERP en Ajustes › ERP" };
  const targetConnId = conn.connection_id ?? effectiveConn;
  if (effectiveConn || conn.connection_id || jr.connection_id) {
    try {
      await assertConnectionMatch({
        db,
        companyId,
        module: "diarios_erp",
        action: "voidJournal",
        entityType: "erp_journals",
        entityId: jr.id,
        recordConnectionId: jr.connection_id,
        targetConnectionId: targetConnId,
        activeConnectionId: connOpt,
      });
    } catch (e) {
      return { ok: false, preview, message: isErpFirewallError(e) ? e.message : String(e) };
    }
  }
  const pedido = anularParams({ empresa: conn.erp_company, sucursal: conn.erp_branch, codigo: jr.asto_code, modo: preview ? "vista_previa" : "activo", cedula: f.cedula ?? "" });
  if (typeof pedido === "string") return { ok: false, preview, message: pedido };
  const res = await callErp(conn, "/v1/anular-asiento", pedido, (c) => anularAsiento(c, pedido), fetchImpl, OLD_AGENT_VOID);
  if (!res.ok) return { ok: false, preview, message: res.message };
  const out = res.body as ResultadoAnular;
  if (out.estado === "error") return { ok: false, preview, message: out.mensaje };
  if (out.estado === "se_anularia") return { ok: true, preview, message: `Vista previa: ${out.mensaje}. No se escribió en el ERP` };
  const voidArgs = targetConnId
    ? { p_company: companyId, p_journal: jr.id, p_message: out.mensaje, p_connection: targetConnId }
    : { p_company: companyId, p_journal: jr.id, p_message: out.mensaje };
  const { data: n, error: vErr } = await db.rpc("erp_journal_void", voidArgs);
  if (vErr) return { ok: false, preview, message: `${out.mensaje}, pero la app no pudo registrarlo (${vErr.message}); vuelve a pulsar Anular, no se repite en el ERP` };
  const m = Number(n) || 0;
  return { ok: true, preview, message: `${out.mensaje}. ${m} ${m === 1 ? "movimiento volvió" : "movimientos volvieron"} a pendiente de enviar` };
}
