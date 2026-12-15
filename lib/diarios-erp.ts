// Diarios contables de la app → asiento del ERP (saeasto + saedasi, migración 0063, agente 1.11). Corre solo en el servidor.
// Un envío = los movimientos listos y sin exportar de un tipo en un mes, sumados por cuenta y centro (consolidateMonth),
// con la conexión de Bodega › Ajustes (agente o directa) y las consultas fijas de agente/asientos.mjs.
import { asientoParams, grabarAsiento } from "@/agente/asientos.mjs";
import type { PedidoAsiento, ResultadoAsiento } from "@/agente/asientos.mjs";
import { callErp, type InvMode } from "./descargos-erp";
import { consolidateMonth, monthRange, sourceDoc, SOURCES, type ConsolidatedLine, type MonthLine, type Source } from "./diarios";
import { inventoryConnection } from "./inventario-erp";
import type { supabaseServer } from "./supabase/server";

type Db = Awaited<ReturnType<typeof supabaseServer>>;

export const ASTO_MODE_LABEL: Record<InvMode, string> = {
  apagado: "Apagado (los diarios se exportan en Excel)",
  vista_previa: "Vista previa (no escribe en el ERP)",
  activo: "Activo (botón «Enviar al ERP» en Diarios)",
};

/** Tipo de diario del ERP (saetidu) por tipo de movimiento: lo eligió Freddy el 2026-12-15. */
export const DEFAULT_TIDU: Record<Source, string> = {
  descargo: "010", siembra: "010", cosecha: "009", transferencia: "051", prorrateo: "051", valor_razonable: "051", ajuste_corrida: "051",
};

export type AstoSettings = { mode: InvMode; tidu: Record<Source, string>; estado: string };

/** Modo, tipos de diario y estado del asiento (null si falta la migración 0063). */
export async function astoSettings(db: Db, companyId: string): Promise<AstoSettings | null> {
  const { data, error } = await db.from("inventory_settings").select("erp_asto_mode, erp_asto_tidu, erp_asto_estado").eq("company_id", companyId).maybeSingle();
  if (error) return null;
  const d = (data ?? {}) as { erp_asto_mode?: InvMode; erp_asto_tidu?: Record<string, string> | null; erp_asto_estado?: string };
  return { mode: d.erp_asto_mode ?? "vista_previa", tidu: { ...DEFAULT_TIDU, ...(d.erp_asto_tidu ?? {}) }, estado: d.erp_asto_estado ?? "MY" };
}

/** Referencia del asiento en el ERP (al inicio de asto_det_asto): evita grabar dos veces el mismo diario. */
export function journalReference(month: string, source: Source, part: number): string {
  return `ACUIMACHALA DIARIO ${source.toUpperCase().replace(/_/g, " ")} ${month}${part > 1 ? ` P${part}` : ""}`;
}

/** Pedido para el agente a partir de las líneas del diario. Devuelve el texto del error o el pedido validado. */
export function toPedidoAsiento(
  conn: { erp_company: string | number | null; erp_branch: string | number | null }, s: AstoSettings,
  j: { month: string; source: Source; part: number; lines: ConsolidatedLine[]; cedula: string | null; preview: boolean },
): string | PedidoAsiento {
  const sinCuenta = j.lines.filter((l) => !l.account_code);
  if (sinCuenta.length) return "Hay líneas sin cuenta contable: configúralas en Cuentas contables y actualiza los diarios del mes";
  const doc = sourceDoc(j.month, j.source) + (j.part > 1 ? ` (parte ${j.part})` : "");
  return asientoParams({
    empresa: conn.erp_company, sucursal: conn.erp_branch, modo: j.preview ? "vista_previa" : "activo",
    tidu: s.tidu[j.source], estado: s.estado, referencia: journalReference(j.month, j.source, j.part),
    fecha: monthRange(j.month).to, cedula: j.cedula ?? "", detalle: `${doc} · Acuimachala`,
    lineas: j.lines.map((l) => ({ cuenta: l.account_code, nombre: l.account_name, centro: l.cost_center_code, debe: l.debit, haber: l.credit, detalle: doc })),
  });
}

const OLD_AGENT = "El agente es de una versión anterior: actualízalo a la 1.11 (agente/actualizar.ps1) para enviar diarios al ERP";

export type JournalSend = { ok: boolean; preview: boolean; estado?: ResultadoAsiento["estado"]; codigo?: string | null; message: string };

/**
 * Envía al ERP el diario de un tipo de movimiento en un mes: solo los movimientos listos y aún sin exportar.
 * Con `preview` (o con el modo en vista previa) corre en solo lectura y no marca nada.
 */
export async function sendJournal(
  db: Db, companyId: string, j: { month: string; source: Source; preview?: boolean; cedula: string | null }, fetchImpl: typeof fetch = fetch,
): Promise<JournalSend> {
  const s = await astoSettings(db, companyId);
  const preview = !!j.preview || s?.mode !== "activo";
  const doc = sourceDoc(j.month, j.source);
  if (!s) return { ok: false, preview, message: "Falta ejecutar la migración 0063_diarios_erp.sql en Supabase" };
  if (s.mode === "apagado") return { ok: false, preview, message: "El envío de diarios al ERP está apagado (Ajustes › Diarios en el ERP)" };
  if (!Object.hasOwn(SOURCES, j.source)) return { ok: false, preview, message: "Tipo de diario desconocido" };

  const r = monthRange(j.month);
  const { data: rows, error } = await db.from("accounting_entries").select("id, status")
    .eq("company_id", companyId).eq("source", j.source).gte("date", r.from).lte("date", r.to).is("exported_at", null).neq("status", "anulado").range(0, 9999);
  if (error) return { ok: false, preview, message: error.message };
  const all = (rows ?? []) as { id: string; status: string }[];
  const faltan = all.filter((e) => e.status !== "listo").length;
  if (faltan) return { ok: false, preview, message: `${doc}: ${faltan} ${faltan === 1 ? "movimiento no tiene" : "movimientos no tienen"} cuentas completas. Configúralas en Cuentas contables y actualiza los diarios del mes` };
  const ids = new Set(all.map((e) => e.id));
  if (ids.size === 0) return { ok: false, preview, message: `${doc}: no hay movimientos pendientes de enviar` };

  const lr = await db.from("accounting_entry_lines")
    .select("entry_id, account_code, account_name, cost_center_code, debit, credit, accounting_entries!inner(source, status, exported_at, date)")
    .eq("company_id", companyId).eq("accounting_entries.source", j.source).eq("accounting_entries.status", "listo")
    .is("accounting_entries.exported_at", null).gte("accounting_entries.date", r.from).lte("accounting_entries.date", r.to).range(0, 99999);
  if (lr.error) return { ok: false, preview, message: lr.error.message };
  const lines = consolidateMonth(((lr.data ?? []) as unknown as (MonthLine & { entry_id: string })[]).filter((l) => ids.has(l.entry_id)));

  const { conn, error: connErr } = await inventoryConnection(db, companyId);
  if (!conn) return { ok: false, preview, message: connErr ?? "Elige la conexión del ERP en Bodega › Ajustes" };
  const { data: next, error: partErr } = await db.rpc("erp_journal_next_part", { p_company: companyId, p_month: j.month, p_source: j.source });
  if (partErr) return { ok: false, preview, message: partErr.message };
  const part = Number(next) || 1;

  const pedido = toPedidoAsiento(conn, s, { month: j.month, source: j.source, part, lines, cedula: j.cedula, preview });
  if (typeof pedido === "string") return { ok: false, preview, message: `${doc}: ${pedido}` };
  const res = await callErp(conn, "/v1/asiento", pedido, (c) => grabarAsiento(c, pedido), fetchImpl, OLD_AGENT);
  if (!res.ok) return { ok: false, preview, message: `${doc}: ${res.message}` };
  const out = res.body as ResultadoAsiento;
  if (out.estado === "error") return { ok: false, preview, estado: out.estado, message: `${doc}: ${out.mensaje}` };
  if (out.estado === "se_enviaria") {
    return { ok: true, preview: true, estado: out.estado, codigo: out.codigo,
      message: `Vista previa del ${doc}: ${out.mensaje}. ${lines.length} líneas de ${ids.size} movimientos. No se escribió en el ERP` };
  }

  const { data: n, error: recErr } = await db.rpc("erp_journal_record", {
    p_company: companyId, p_month: j.month, p_source: j.source, p_part: part, p_referencia: pedido.referencia, p_tidu: pedido.tidu,
    p_code: out.codigo, p_status: out.estado, p_total: out.total, p_lines: lines.length, p_message: out.mensaje, p_entries: [...ids],
  });
  if (recErr) return { ok: false, preview, estado: out.estado, codigo: out.codigo, message: `${doc}: ${out.mensaje}, pero la app no pudo marcarlo (${recErr.message}). Vuelve a enviarlo: el ERP no lo duplica` };
  return { ok: true, preview: false, estado: out.estado, codigo: out.codigo, message: `${doc}: ${out.mensaje} (${n ?? ids.size} movimientos marcados como exportados)` };
}
