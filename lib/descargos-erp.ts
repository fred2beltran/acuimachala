// Salidas de bodega de la app → ERP (egreso en saeminv + saedmov): descargos y siembras. Corre solo en el servidor.
// La bitácora (erp_inventory_sync, migración 0042) se llena sola al grabar un descargo o una siembra. Aquí se envía por la
// conexión de Bodega › Ajustes (agente o directa), con las consultas fijas de agente/movimientos-inventario.mjs.
import { Client } from "pg";
import { anularEgreso, anularParams, costosEgresos, costosParams, movimientoInventario, movimientoParams } from "@/agente/movimientos-inventario.mjs";
import type { EgresoCosto, LineaResultado, PedidoAnular, PedidoEgreso, RespuestaAnular, ResultadoEgreso } from "@/agente/movimientos-inventario.mjs";
import { describePgError, type SslMode } from "./conexiones";
import { describeAgentResponse } from "./conexiones-agente";
import { decryptSecret } from "./conexiones-cifrado";
import { inventoryConnection } from "./inventario-erp";
import type { supabaseServer } from "./supabase/server";

type Db = Awaited<ReturnType<typeof supabaseServer>>;
type Conn = NonNullable<Awaited<ReturnType<typeof inventoryConnection>>["conn"]>;

export type InvMode = "apagado" | "vista_previa" | "activo";
export const INV_MODE_LABEL: Record<InvMode, string> = {
  apagado: "Apagado",
  vista_previa: "Vista previa (no escribe en el ERP)",
  activo: "Activo (graba el egreso al grabar el descargo o la siembra)",
};
export type InvStatus = "pendiente" | "enviado" | "existia" | "error" | "anulado";
export const INV_STATUS_LABEL: Record<InvStatus | "se_enviaria", { text: string; cls: string }> = {
  pendiente: { text: "Pendiente", cls: "amarillo" },
  se_enviaria: { text: "Se grabaría", cls: "amarillo" },
  enviado: { text: "Grabado en el ERP", cls: "verde" },
  existia: { text: "Ya estaba en el ERP", cls: "verde" },
  error: { text: "Error", cls: "rojo" },
  anulado: { text: "Anulado", cls: "neutral" },
};

export type InvSource = "descargo" | "siembra";
export const SOURCE_LABEL: Record<InvSource, string> = { descargo: "Descargo", siembra: "Siembra" };

/** Lo que arma la base (erp_inv_payload) para cada movimiento pendiente. */
export type IssuePayload = {
  sync_id: string; source: InvSource; issue_id?: string; cycle_id?: string; documento: string; referencia: string; fecha: string; bodega: string | null; bodega_nombre: string | null;
  cedula: string | null; observacion: string;
  lineas: { producto: string; nombre: string; cantidad: number | string; costo_app: number | string | null; centro: string | null; cuenta: string | null }[];
};

export type InvSettings = { mode: InvMode; tran: string };

/** Modo y transacción de la empresa (null si falta la migración 0042). */
export async function invSettings(db: Db, companyId: string): Promise<InvSettings | null> {
  const { data, error } = await db.from("inventory_settings").select("erp_inv_mode, erp_inv_tran").eq("company_id", companyId).maybeSingle();
  if (error) return null;
  return { mode: (data?.erp_inv_mode as InvMode | undefined) ?? "vista_previa", tran: (data?.erp_inv_tran as string | undefined) ?? "C001" };
}

/** Pedido para el agente a partir del descargo. Devuelve el texto del error o el pedido validado. */
export function toPedido(conn: Pick<Conn, "erp_company" | "erp_branch">, s: InvSettings, p: IssuePayload, preview: boolean, cedulaEnvia?: string | null): string | PedidoEgreso {
  const sinCuenta = p.lineas.filter((l) => !l.cuenta).map((l) => l.producto);
  if (sinCuenta.length) return `Falta la cuenta contable (crédito) de ${[...new Set(sinCuenta)].join(", ")} en Cuentas contables`;
  if (!p.bodega || !/^\d+$/.test(p.bodega)) return `La bodega ${p.bodega_nombre ?? ""} no tiene un código numérico del ERP`.replace("  ", " ");
  return movimientoParams({
    empresa: conn.erp_company, sucursal: conn.erp_branch, bodega: p.bodega, modo: preview ? "vista_previa" : "activo",
    transaccion: s.tran, referencia: p.referencia, fecha: p.fecha, cedula: p.cedula || cedulaEnvia || "", observacion: p.observacion,
    // Detalle por línea en el ERP (dmov_det_dmov): documento de la app y centro de costo.
    lineas: p.lineas.map((l) => ({ producto: l.producto, cantidad: Number(l.cantidad), centro: l.centro, cuenta: l.cuenta, detalle: [p.documento, l.centro].filter(Boolean).join(" · ") })),
  });
}

export type SendResult = { ok: true; r: ResultadoEgreso } | { ok: false; message: string };

const OLD_AGENT = "El agente es de una versión anterior: actualízalo a la 1.6 (agente/actualizar.ps1) para grabar descargos en el ERP";
const sslOption = (mode: SslMode | null) => (!mode || mode === "disable" ? false : mode === "require" ? { rejectUnauthorized: true } : { rejectUnauthorized: false });

export function erpMessage(code: string | undefined, message: string, host: string): string {
  if (code === "42501") return `El usuario del ERP de la conexión no tiene permiso: ${message}`;
  if (code === "42P01") return `Falta una tabla en el ERP: ${message}`;
  if (code === "23505") return `El ERP rechazó un número repetido: ${message}`;
  if (code === "23503") return `El ERP rechazó un dato que no existe en sus tablas: ${message}`;
  return describePgError({ code, message }, host);
}

/** Manda un descargo al ERP por el agente o directo. No lanza errores: los devuelve como mensaje. */
export async function sendEgreso(conn: Conn, pedido: PedidoEgreso, fetchImpl: typeof fetch = fetch): Promise<SendResult> {
  const r = await callErp(conn, "/v1/movimiento-inventario", pedido, (c) => movimientoInventario(c, pedido), fetchImpl);
  return r.ok ? { ok: true, r: r.body as ResultadoEgreso } : r;
}

/** Anula en el ERP un egreso que sigue pendiente de contabilizar. */
export async function sendAnular(conn: Conn, pedido: PedidoAnular, fetchImpl: typeof fetch = fetch): Promise<{ ok: true; r: Extract<RespuestaAnular, { ok: true }> } | { ok: false; message: string }> {
  const r = await callErp(conn, "/v1/anular-movimiento", pedido, (c) => anularEgreso(c, pedido), fetchImpl);
  return r.ok ? { ok: true, r: r.body as Extract<RespuestaAnular, { ok: true }> } : r;
}

type Direct = (client: Client) => Promise<{ ok: true } | { ok: false; code: string; message: string }>;

async function callErp(conn: Conn, path: string, pedido: object, direct: Direct, fetchImpl: typeof fetch, oldAgent = OLD_AGENT): Promise<{ ok: true; body: unknown } | { ok: false; message: string }> {
  if (!conn.host || !conn.password_enc) return { ok: false, message: "Elige la conexión del ERP en Bodega › Ajustes" };
  let password: string;
  try { password = decryptSecret(conn.password_enc); } catch (e) { return { ok: false, message: (e as Error).message }; }

  if (conn.mode === "agente" && conn.agent_url && conn.agent_key_enc) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    try {
      headers.authorization = `Bearer ${decryptSecret(conn.agent_key_enc)}`;
      if (conn.cf_access_client_id && conn.cf_access_secret_enc) {
        headers["CF-Access-Client-Id"] = conn.cf_access_client_id;
        headers["CF-Access-Client-Secret"] = decryptSecret(conn.cf_access_secret_enc);
      }
    } catch (e) { return { ok: false, message: (e as Error).message }; }
    let res: Response;
    try {
      res = await fetchImpl(`${conn.agent_url.replace(/\/+$/, "")}${path}`, {
        method: "POST", headers, redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(25000),
        body: JSON.stringify({
          host: conn.host, port: conn.port, database: conn.database_name, user: conn.username, password, ssl_mode: conn.ssl_mode, ...pedido,
        }),
      });
    } catch (e) {
      return { ok: false, message: (e as Error)?.name === "TimeoutError" ? "El agente no respondió a tiempo: revisa en la bitácora antes de reintentar" : "No se pudo llegar al agente: revisa el túnel" };
    }
    if (res.status >= 300 && res.status < 400) return { ok: false, message: "Cloudflare Access pidió iniciar sesión: falta el service token" };
    const body = await res.json().catch(() => null);
    if (res.status === 200 && body?.ok && (typeof body.estado === "string" || Array.isArray(body.egresos))) return { ok: true, body };
    if (res.status === 404 && body?.error === "ruta") return { ok: false, message: oldAgent };
    if (res.status === 200 && body?.ok === false) return { ok: false, message: erpMessage(body.code, String(body.message ?? ""), conn.host) };
    return { ok: false, message: describeAgentResponse(res.status, body, conn.host).message };
  }

  const client = new Client({
    host: conn.host, port: conn.port ?? 5432, database: conn.database_name ?? undefined, user: conn.username ?? undefined, password,
    ssl: sslOption(conn.ssl_mode), connectionTimeoutMillis: 8000, query_timeout: 20000, statement_timeout: 20000, application_name: "acuimachala",
  });
  client.on("error", () => {});
  try {
    await client.connect();
    const r = await direct(client);
    return r.ok ? { ok: true, body: r } : { ok: false, message: erpMessage(r.code, r.message, conn.host) };
  } catch (e) {
    return { ok: false, message: describePgError(e, conn.host) };
  } finally {
    await client.end().catch(() => {});
  }
}

export type IssueOutcome = {
  sync_id: string; source: InvSource; documento: string; estado: InvStatus | "se_enviaria"; mensaje: string;
  num_comp: number | null; num_sec: string | null; total: number; lineas: (LineaResultado & { nombre: string; costo_app: number | null })[];
};
export type InvSyncSummary = { ok: boolean; mode: InvMode; preview: boolean; message: string; resultados: IssueOutcome[] };

/** Costo de la app frente al del ERP: aviso si difieren en más de medio centavo por unidad. */
export function costoDistinto(app: number | null, erp: number): boolean {
  return app != null && Math.abs(app - erp) > 0.005;
}

/**
 * Envía al ERP los movimientos pendientes de la empresa (o solo `syncId`). Con `preview` (o en modo vista previa)
 * corre en solo lectura y no cambia la bitácora. Sin `preview`, solo escribe si el modo es «activo».
 */
export async function syncIssues(db: Db, companyId: string, opts: { syncId?: string; preview?: boolean; cedula?: string | null } = {}, fetchImpl: typeof fetch = fetch): Promise<InvSyncSummary> {
  const s = await invSettings(db, companyId);
  const base = { preview: !!opts.preview, resultados: [] as IssueOutcome[] };
  if (s === null) return { ...base, ok: false, mode: "apagado", message: "Falta ejecutar la migración 0042_descargos_erp.sql en Supabase" };
  if (s.mode === "apagado") return { ...base, ok: true, mode: s.mode, message: "El envío de descargos al ERP está apagado" };
  const preview = !!opts.preview || s.mode !== "activo";
  if (!opts.preview && s.mode !== "activo") return { ...base, ok: true, mode: s.mode, message: "Modo vista previa: no se escribió en el ERP" };

  const { data, error } = await db.rpc("erp_inv_pending", { p_company: companyId, p_sync: opts.syncId ?? null });
  if (error) return { ...base, preview, ok: false, mode: s.mode, message: error.message };
  const pend = (data ?? []) as IssuePayload[];
  if (pend.length === 0) return { ...base, preview, ok: true, mode: s.mode, message: "No hay movimientos pendientes de enviar" };

  const { conn, error: connError } = await inventoryConnection(db, companyId);
  if (connError || !conn) return { ...base, preview, ok: false, mode: s.mode, message: connError ?? "Falta configurar la conexión del ERP en Bodega › Ajustes" };

  const resultados: IssueOutcome[] = [];
  // Uno por uno: cada movimiento es su propia transacción en el ERP (si uno falla, los demás siguen).
  for (const p of pend) {
    const out = (estado: IssueOutcome["estado"], mensaje: string, r?: ResultadoEgreso): IssueOutcome => {
      const byCode = new Map(p.lineas.map((l) => [l.producto, l]));
      return {
        sync_id: p.sync_id, source: p.source, documento: p.documento, estado, mensaje, num_comp: r?.num_comp ?? null, num_sec: r?.num_sec ?? null, total: r?.total ?? 0,
        lineas: (r?.lineas ?? []).map((l) => {
          const a = byCode.get(l.producto);
          return { ...l, nombre: a?.nombre ?? l.producto, costo_app: a?.costo_app == null ? null : Number(a.costo_app) };
        }),
      };
    };
    const pedido = toPedido(conn, s, p, preview, opts.cedula);
    if (typeof pedido === "string") {
      if (!preview) await db.rpc("erp_inv_result", { p_company: companyId, p_sync: p.sync_id, p_result: { estado: "error", mensaje: pedido } });
      resultados.push(out("error", pedido));
      continue;
    }
    const sent = await sendEgreso(conn, pedido, fetchImpl);
    if (!sent.ok) {
      if (!preview) await db.rpc("erp_inv_failed", { p_company: companyId, p_sync: p.sync_id, p_message: sent.message });
      resultados.push(out("error", sent.message));
      continue;
    }
    const r = sent.r;
    if (!preview) {
      const { error: saveError } = await db.rpc("erp_inv_result", { p_company: companyId, p_sync: p.sync_id, p_result: { ...r, transaccion: pedido.transaccion } });
      if (saveError) { resultados.push(out("error", `El ERP respondió (${r.mensaje}), pero no se pudo guardar en la app: ${saveError.message}`, r)); continue; }
    }
    resultados.push(out(r.estado, r.mensaje, r));
  }
  const c = (e: string) => resultados.filter((x) => x.estado === e).length;
  const parts = [
    c("se_enviaria") && `${c("se_enviaria")} se grabarían`,
    c("enviado") && `${c("enviado")} grabados en el ERP`,
    c("existia") && `${c("existia")} ya estaban`,
    c("error") && `${c("error")} con error`,
  ].filter(Boolean);
  return { ok: c("error") === 0, mode: s.mode, preview, resultados, message: (preview ? "Vista previa, sin escribir en el ERP: " : "") + parts.join(", ") };
}

/**
 * Después de grabar un descargo o una siembra: lo envía en ese momento si el modo es «activo».
 * Nunca falla (el resultado queda en la bitácora).
 */
export async function pushAfterSave(db: Db, companyId: string, ref: { issueId?: string; cycleId?: string }): Promise<void> {
  try {
    const q = db.from("erp_inventory_sync").select("id").eq("company_id", companyId);
    const { data } = await (ref.issueId ? q.eq("issue_id", ref.issueId) : q.eq("cycle_id", ref.cycleId ?? "")).maybeSingle();
    if (data?.id) await syncIssues(db, companyId, { syncId: data.id as string });
  } catch {
    // La acción del usuario no se detiene por el ERP.
  }
}

/**
 * Anular un descargo que ya está en el ERP: lo anula primero allá (solo si sigue pendiente de contabilizar) y deja
 * constancia en la bitácora. Devuelve null si se puede seguir con la anulación en la app, o el motivo para no hacerlo.
 */
export async function voidInErp(db: Db, companyId: string, issueId: string, reason: string, fetchImpl: typeof fetch = fetch, cedula: string | null = null): Promise<string | null> {
  const { data: syncId, error } = await db.rpc("erp_inv_void_check", { p_issue: issueId, p_reason: reason });
  if (error) return error.code === "PGRST202" || error.code === "42883" ? null : error.message;
  if (!syncId) return null; // no está en el ERP
  const { data: row } = await db.from("erp_inventory_sync").select("erp_tran, erp_num_comp, reference, erp_voided_at").eq("id", syncId).maybeSingle();
  if (row?.erp_voided_at) return null;
  const s = await invSettings(db, companyId);
  if (!s || s.mode !== "activo") return "Este descargo está en el ERP y el envío al ERP no está activo (Ajustes › Descargos en el ERP): actívalo para anularlo allá";
  const { conn, error: connError } = await inventoryConnection(db, companyId);
  if (connError || !conn) return connError ?? "Falta configurar la conexión del ERP en Bodega › Ajustes";
  const pedido = anularParams({ empresa: conn.erp_company, modo: "activo", transaccion: row?.erp_tran ?? s.tran, num_comp: row?.erp_num_comp, referencia: row?.reference, cedula });
  if (typeof pedido === "string") return pedido;
  const r = await sendAnular(conn, pedido, fetchImpl);
  if (!r.ok) return `No se pudo anular en el ERP: ${r.message}`;
  await db.rpc("erp_inv_voided", { p_company: companyId, p_sync: syncId, p_result: r.r });
  return r.r.estado === "anulado" || r.r.estado === "ya_anulado" ? null : r.r.mensaje;
}

// ---------------------------------------------------------------------------------------------------------
// Costo recalculado por el ERP (0044, agente 1.7). El ERP reescribe el costo de saedmov al correr su proceso de
// costo promedio (devoluciones, modificaciones, anulaciones; sin horario fijo). La app relee el costo de los egresos
// que grabó y, si cambió, recalcula el descargo o la siembra (lo hace erp_inv_cost_apply en la base).

const OLD_AGENT_COSTS = "El agente es de una versión anterior: actualízalo a la 1.7 (agente/actualizar.ps1) para traer el costo recalculado por el ERP";
/** Cada cuánto se relee sola al abrir Bodega › En el ERP o Diarios contables. */
export const COST_CHECK_MINUTES = 30;

export type CostCheck = { ok: boolean; ran: boolean; message: string; revisados: number; cambiados: number; lineas: number; alertas: number; avisos: string[] };
type Target = { sync_id: string; transaccion: string; num_comp: number; referencia: string };

/** Hace falta releer: nunca se hizo o pasaron más de `minutes` minutos. */
export function costCheckDue(lastIso: string | null | undefined, minutes = COST_CHECK_MINUTES, now = Date.now()): boolean {
  if (!lastIso) return true;
  const t = Date.parse(lastIso);
  return !Number.isFinite(t) || now - t >= minutes * 60_000;
}

/** Texto corto del resultado de la relectura. */
export function costCheckMessage(r: Pick<CostCheck, "revisados" | "cambiados" | "lineas" | "alertas">): string {
  if (r.revisados === 0) return "No hay egresos en el ERP que revisar";
  const parts = [`${r.revisados} ${r.revisados === 1 ? "egreso revisado" : "egresos revisados"}`];
  parts.push(r.cambiados ? `${r.cambiados} con costo actualizado (${r.lineas} ${r.lineas === 1 ? "línea" : "líneas"})` : "sin cambios de costo");
  if (r.alertas) parts.push(`${r.alertas} con alerta`);
  return parts.join(", ");
}

/**
 * Relee en el ERP el costo de los egresos que grabó la app y trae los cambios. Con `force` corre siempre; si no, solo
 * si pasaron COST_CHECK_MINUTES desde la última vez. Solo administración (la base lo exige). No lanza errores.
 */
export async function checkErpCosts(db: Db, companyId: string, opts: { force?: boolean } = {}, fetchImpl: typeof fetch = fetch): Promise<CostCheck> {
  const base: CostCheck = { ok: true, ran: false, message: "", revisados: 0, cambiados: 0, lineas: 0, alertas: 0, avisos: [] };
  const st = await db.from("inventory_settings").select("erp_inv_mode, erp_cost_checked_at").eq("company_id", companyId).maybeSingle();
  if (st.error) return { ...base, ok: false, message: "Falta ejecutar la migración 0044_costo_erp_recalculado.sql en Supabase" };
  if ((st.data?.erp_inv_mode as InvMode | undefined) === "apagado") return { ...base, message: "El envío de descargos al ERP está apagado" };
  if (!opts.force && !costCheckDue(st.data?.erp_cost_checked_at as string | null | undefined)) return { ...base, message: "Revisado hace poco" };

  const { data, error } = await db.rpc("erp_inv_cost_targets", { p_company: companyId });
  if (error) return { ...base, ok: false, message: error.code === "PGRST202" ? "Falta ejecutar la migración 0044_costo_erp_recalculado.sql en Supabase" : error.message };
  const targets = (data ?? []) as Target[];
  const { conn, error: connError } = targets.length ? await inventoryConnection(db, companyId) : { conn: null, error: undefined };
  if (targets.length && (connError || !conn)) return { ...base, ok: false, message: connError ?? "Falta configurar la conexión del ERP en Bodega › Ajustes" };

  const read: EgresoCosto[] = [];
  const byTran = new Map<string, Target[]>();
  for (const t of targets) byTran.set(t.transaccion, [...(byTran.get(t.transaccion) ?? []), t]);
  for (const [transaccion, list] of byTran) {
    const pedido = costosParams({ empresa: conn!.erp_company, transaccion, egresos: list.map((t) => ({ num_comp: t.num_comp, referencia: t.referencia })) });
    if (typeof pedido === "string") return { ...base, ok: false, message: pedido };
    const r = await callErp(conn!, "/v1/costos-movimientos", pedido, (c) => costosEgresos(c, pedido), fetchImpl, OLD_AGENT_COSTS);
    if (!r.ok) return { ...base, ok: false, message: r.message };
    read.push(...((r.body as { egresos: EgresoCosto[] }).egresos ?? []));
  }

  // Aunque no haya egresos, se guarda la hora de la revisión.
  const applied = await db.rpc("erp_inv_cost_apply", { p_company: companyId, p_egresos: read });
  if (applied.error) return { ...base, ok: false, message: applied.error.message };
  const a = applied.data as { revisados: number; cambiados: number; lineas: number; alertas: number; avisos: string[] };
  const out = { ...base, ran: true, revisados: a.revisados, cambiados: a.cambiados, lineas: a.lineas, alertas: a.alertas, avisos: a.avisos ?? [] };
  return { ...out, ok: a.alertas === 0, message: costCheckMessage(out) };
}
