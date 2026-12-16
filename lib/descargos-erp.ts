// Movimientos de bodega de la app → ERP (saeminv + saedmov): descargos y siembras como egreso y, desde 0049, la cosecha
// como ingreso de producción (005, bodega 4). Corre solo en el servidor.
// La bitácora (erp_inventory_sync, migración 0042) se llena sola al grabar un descargo o una siembra. Aquí se envía por la
// conexión de Bodega › Ajustes (agente o directa), con las consultas fijas de agente/movimientos-inventario.mjs.
import { Client } from "pg";
import { anularEgreso, anularParams, costosEgresos, costosParams, movimientoInventario, movimientoParams } from "@/agente/movimientos-inventario.mjs";
import type { EgresoCosto, LineaResultado, PedidoAnular, PedidoEgreso, RespuestaAnular, ResultadoEgreso } from "@/agente/movimientos-inventario.mjs";
import { describePgError, type SslMode } from "./conexiones";
import { describeAgentResponse } from "./conexiones-agente";
import { decryptSecret } from "./conexiones-cifrado";
import { assertBatchConnectionMatch, assertConnectionMatch, isErpFirewallError } from "./erp-firewall";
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
/** Cosecha como ingreso de producción (0049): modo propio, en vista previa hasta revisar el primero con Freddy. */
export const ING_MODE_LABEL: Record<InvMode, string> = {
  apagado: "Apagado",
  vista_previa: "Vista previa (no escribe en el ERP)",
  activo: "Activo (graba el ingreso al registrar la cosecha)",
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

export type InvSource = "descargo" | "siembra" | "cosecha";
export const SOURCE_LABEL: Record<InvSource, string> = { descargo: "Descargo", siembra: "Siembra", cosecha: "Cosecha" };

/** Lo que arma la base (erp_inv_payload) para cada movimiento pendiente. */
export type IssuePayload = {
  sync_id: string; connection_id?: string | null; connection_code?: string | null;
  source: InvSource; issue_id?: string; cycle_id?: string; harvest_id?: string; tipo?: "egreso" | "ingreso"; transaccion?: string;
  documento: string; referencia: string; fecha: string; bodega: string | null; bodega_nombre: string | null;
  cedula: string | null; observacion: string;
  lineas: { producto: string | null; nombre: string; cantidad: number | string; costo_app: number | string | null; centro: string | null; cuenta: string | null; total?: number | string | null }[];
};

/** Modo y transacción de los egresos (0042) y, con 0049, de la cosecha como ingreso (ingMode null sin 0049). */
export type InvSettings = { mode: InvMode; tran: string; ingMode: InvMode | null; ingTran: string; ingBodega: string };

/** Modo de envío de un movimiento: la cosecha tiene el suyo. */
export const modeFor = (s: InvSettings, source: InvSource): InvMode => (source === "cosecha" ? s.ingMode ?? "apagado" : s.mode);

/** Modo y transacción de la conexión ERP (null si falta la migración 0042). */
export async function invSettings(db: Db, companyId: string, connectionId?: string | null): Promise<InvSettings | null> {
  if (connectionId) {
    const res = await db
      .from("erp_connection_settings")
      .select("erp_inv_mode, erp_inv_tran, erp_ing_mode, erp_ing_tran, harvest_warehouse_code")
      .eq("company_id", companyId)
      .eq("connection_id", connectionId)
      .maybeSingle();
    if (!res.error) {
      const d = (res.data ?? {}) as Record<string, string | undefined>;
      return {
        mode: (d.erp_inv_mode as InvMode | undefined) ?? "vista_previa",
        tran: d.erp_inv_tran ?? "C001",
        ingMode: (d.erp_ing_mode as InvMode | undefined) ?? "vista_previa",
        ingTran: d.erp_ing_tran ?? "005",
        ingBodega: d.harvest_warehouse_code ?? "4",
      };
    }
  }
  const q = (cols: string) => db.from("inventory_settings").select(cols).eq("company_id", companyId).maybeSingle();
  let { data, error } = await q("erp_inv_mode, erp_inv_tran, erp_ing_mode, erp_ing_tran, harvest_warehouse_code");
  const has0049 = !error;
  if (error) ({ data, error } = await q("erp_inv_mode, erp_inv_tran"));
  if (error) return null;
  const d = (data ?? {}) as Record<string, string | undefined>;
  return {
    mode: (d.erp_inv_mode as InvMode | undefined) ?? "vista_previa", tran: d.erp_inv_tran ?? "C001",
    ingMode: has0049 ? ((d.erp_ing_mode as InvMode | undefined) ?? "vista_previa") : null, ingTran: d.erp_ing_tran ?? "005", ingBodega: d.harvest_warehouse_code ?? "4",
  };
}

/** Pedido para el agente a partir del descargo. Devuelve el texto del error o el pedido validado. */
export function toPedido(conn: Pick<Conn, "erp_company" | "erp_branch">, s: InvSettings, p: IssuePayload, preview: boolean, cedulaEnvia?: string | null): string | PedidoEgreso {
  const ingreso = p.tipo === "ingreso";
  if (ingreso && p.lineas.some((l) => !l.producto)) return "Falta el código del producto camarón (entero o cola) en Ajustes › Cosecha en el ERP";
  if (ingreso && p.lineas.some((l) => l.total == null)) return "La cosecha aún no tiene costo: revisa su valoración en la corrida";
  const sinCuenta = p.lineas.filter((l) => !l.cuenta).map((l) => l.producto);
  if (sinCuenta.length) return `Falta la cuenta contable (${ingreso ? "inventario" : "crédito"}) de ${[...new Set(sinCuenta)].join(", ")} en Cuentas contables`;
  if (!p.bodega || !/^\d+$/.test(p.bodega)) return `La bodega ${p.bodega_nombre ?? ""} no tiene un código numérico del ERP`.replace("  ", " ");
  return movimientoParams({
    empresa: conn.erp_company, sucursal: conn.erp_branch, bodega: p.bodega, modo: preview ? "vista_previa" : "activo",
    tipo: ingreso ? "ingreso" : "egreso", transaccion: p.transaccion ?? s.tran,
    referencia: p.referencia, fecha: p.fecha, cedula: p.cedula || cedulaEnvia || "", observacion: p.observacion,
    // Detalle por línea en el ERP (dmov_det_dmov): documento de la app y centro de costo. El ingreso lleva su valor.
    lineas: p.lineas.map((l) => ({
      producto: l.producto, cantidad: Number(l.cantidad), centro: l.centro, cuenta: l.cuenta, detalle: [p.documento, l.centro].filter(Boolean).join(" · "),
      ...(ingreso ? { total: Number(l.total) } : {}),
    })),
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

const OLD_AGENT_INGRESO = "El agente es de una versión anterior: actualízalo a la 1.10 (agente/actualizar.ps1) para grabar la cosecha en el ERP";

/** Manda un descargo (egreso) o una cosecha (ingreso) al ERP por el agente o directo. No lanza errores: los devuelve como mensaje. */
export async function sendEgreso(conn: Conn, pedido: PedidoEgreso, fetchImpl: typeof fetch = fetch): Promise<SendResult> {
  const ingreso = pedido.tipo === "ingreso";
  const r = await callErp(conn, ingreso ? "/v1/ingreso-inventario" : "/v1/movimiento-inventario", pedido, (c) => movimientoInventario(c, pedido), fetchImpl, ingreso ? OLD_AGENT_INGRESO : OLD_AGENT);
  return r.ok ? { ok: true, r: r.body as ResultadoEgreso } : r;
}

/** Anula en el ERP un egreso que sigue pendiente de contabilizar. */
export async function sendAnular(conn: Conn, pedido: PedidoAnular, fetchImpl: typeof fetch = fetch): Promise<{ ok: true; r: Extract<RespuestaAnular, { ok: true }> } | { ok: false; message: string }> {
  const ingreso = pedido.tipo === "ingreso";
  const r = await callErp(conn, ingreso ? "/v1/anular-ingreso" : "/v1/anular-movimiento", pedido, (c) => anularEgreso(c, pedido), fetchImpl, ingreso ? OLD_AGENT_INGRESO : OLD_AGENT);
  return r.ok ? { ok: true, r: r.body as Extract<RespuestaAnular, { ok: true }> } : r;
}

type Direct = (client: Client) => Promise<{ ok: true } | { ok: false; code: string; message: string }>;

export async function callErp(conn: Conn, path: string, pedido: object, direct: Direct, fetchImpl: typeof fetch, oldAgent = OLD_AGENT): Promise<{ ok: true; body: unknown } | { ok: false; message: string }> {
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
 * Envía al ERP los movimientos pendientes de la conexión indicada (o solo `syncId`). Con `preview` (o en modo vista previa)
 * corre en solo lectura y no cambia la bitácora. Sin `preview`, solo escribe si el modo es «activo».
 * Protegido por Firewall Lógico ERP: cada movimiento se verifica contra la conexión destino antes de enviarlo.
 */
export async function syncIssues(
  db: Db,
  companyId: string,
  opts: { syncId?: string; preview?: boolean; cedula?: string | null; connectionId?: string | null } = {},
  fetchImpl: typeof fetch = fetch,
): Promise<InvSyncSummary> {
  const connOpt = opts.connectionId ?? null;
  const s = await invSettings(db, companyId, connOpt);
  const base = { preview: !!opts.preview, resultados: [] as IssueOutcome[] };
  if (s === null) return { ...base, ok: false, mode: "apagado", message: "Falta ejecutar la migración 0042_descargos_erp.sql en Supabase" };
  if (s.mode === "apagado" && (s.ingMode ?? "apagado") === "apagado") return { ...base, ok: true, mode: s.mode, message: "El envío al ERP está apagado" };
  const preview = !!opts.preview;

  const pendingArgs = connOpt
    ? { p_company: companyId, p_sync: opts.syncId ?? null, p_connection: connOpt }
    : { p_company: companyId, p_sync: opts.syncId ?? null };
  const { data, error } = await db.rpc("erp_inv_pending", pendingArgs);
  if (error) return { ...base, preview, ok: false, mode: s.mode, message: error.message };
  // Cada movimiento con el modo de su tipo: apagado no se envía; sin `preview`, solo se escribe lo que está activo.
  const all = (data ?? []) as IssuePayload[];
  const pend = all.filter((p) => p && modeFor(s, p.source) !== "apagado" && (opts.preview || modeFor(s, p.source) === "activo"));
  if (pend.length === 0) {
    const vista = !opts.preview && all.some((p) => p && modeFor(s, p.source) === "vista_previa");
    return { ...base, preview, ok: true, mode: s.mode, message: vista ? "Modo vista previa: no se escribió en el ERP" : "No hay movimientos pendientes de enviar" };
  }

  const { conn, error: connError } = await inventoryConnection(db, companyId, connOpt);
  if (connError || !conn) {
    const message = connError ?? "Falta configurar la conexión del ERP en Ajustes › ERP";
    if (!opts.preview) {
      for (const p of pend) {
        const failArgs = connOpt
          ? { p_company: companyId, p_sync: p.sync_id, p_message: message, p_connection: connOpt }
          : { p_company: companyId, p_sync: p.sync_id, p_message: message };
        await db.rpc("erp_inv_failed", failArgs);
      }
    }
    return { ...base, preview, ok: false, mode: s.mode, message, resultados: pend.map((p) => ({ sync_id: p.sync_id, source: p.source, documento: p.documento, estado: "error", mensaje: message, num_comp: null, num_sec: null, total: 0, lineas: [] })) };
  }

  const targetConnId = conn.connection_id ?? connOpt;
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
    if (connOpt || conn.connection_id || p.connection_id) {
      try {
        await assertConnectionMatch({
          db,
          companyId,
          module: "inventario_erp",
          action: "syncIssues",
          entityType: "erp_inventory_sync",
          entityId: p.sync_id,
          recordConnectionId: p.connection_id,
          targetConnectionId: targetConnId,
          activeConnectionId: connOpt,
          details: { source: p.source, documento: p.documento },
        });
      } catch (e) {
        resultados.push(out("error", isErpFirewallError(e) ? e.message : String(e)));
        continue;
      }
    }
    const pedido = toPedido(conn, s, p, !!opts.preview, opts.cedula);
    if (typeof pedido === "string") {
      if (!opts.preview) {
        const resArgs = connOpt
          ? { p_company: companyId, p_sync: p.sync_id, p_result: { estado: "error", mensaje: pedido }, p_connection: connOpt }
          : { p_company: companyId, p_sync: p.sync_id, p_result: { estado: "error", mensaje: pedido } };
        await db.rpc("erp_inv_result", resArgs);
      }
      resultados.push(out("error", pedido));
      continue;
    }
    const sent = await sendEgreso(conn, pedido, fetchImpl);
    if (!sent.ok) {
      if (!opts.preview) {
        const failArgs = connOpt
          ? { p_company: companyId, p_sync: p.sync_id, p_message: sent.message, p_connection: connOpt }
          : { p_company: companyId, p_sync: p.sync_id, p_message: sent.message };
        await db.rpc("erp_inv_failed", failArgs);
      }
      resultados.push(out("error", sent.message));
      continue;
    }
    const r = sent.r;
    if (!opts.preview) {
      const resArgs = connOpt
        ? { p_company: companyId, p_sync: p.sync_id, p_result: { ...r, transaccion: pedido.transaccion }, p_connection: connOpt }
        : { p_company: companyId, p_sync: p.sync_id, p_result: { ...r, transaccion: pedido.transaccion } };
      const { error: saveError } = await db.rpc("erp_inv_result", resArgs);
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
export async function pushAfterSave(
  db: Db,
  companyId: string,
  ref: { issueId?: string; cycleId?: string; harvestId?: string },
  connectionId?: string | null,
): Promise<void> {
  try {
    const q = db.from("erp_inventory_sync").select("id, connection_id").eq("company_id", companyId);
    const { data } = await (ref.issueId ? q.eq("issue_id", ref.issueId) : ref.harvestId ? q.eq("harvest_id", ref.harvestId) : q.eq("cycle_id", ref.cycleId ?? "")).maybeSingle();
    const row = data as { id?: string; connection_id?: string | null } | null;
    if (row?.id) {
      await syncIssues(db, companyId, { syncId: row.id, connectionId: connectionId ?? row.connection_id ?? null });
    }
  } catch {
    // La acción del usuario no se detiene por el ERP.
  }
}

// ---------------------------------------------------------------------------------------------------------
// Estado de cada cosecha en el ERP (pedido de Freddy 2026-12-14: COS-000007 no llegó al ERP y la app no lo decía).

/** Fila de la bitácora de una cosecha (lo que muestra la corrida). */
export type HarvestErpRow = {
  harvest_id: string; status: InvStatus; message: string | null; erp_tran: string | null; erp_num_sec: string | null;
  erp_num_comp: number | null; erp_voided_at: string | null;
};
export type HarvestErpState = { cls: "verde" | "amarillo" | "rojo" | "neutral"; text: string; detail: string | null; canSend: boolean; canCheck: boolean };

/** Estado del comprobante en el ERP (minv_est_minv). */
export const ERP_DOC_ESTADO: Record<string, string> = { "1": "pendiente de contabilizar", M: "contabilizado", "0": "anulado" };

/**
 * Qué decirle al usuario sobre una cosecha y el ERP. Nunca devuelve vacío para una cosecha que debería ir al ERP:
 * si no llegó, dice por qué (migración, modo, costo, bitácora, error del ERP).
 */
export function harvestErpState(
  r: HarvestErpRow | undefined,
  h: { legacy?: boolean | null; cost: number | string | null; voided_at: string | null },
  s: InvSettings | null,
): HarvestErpState {
  const st = (cls: HarvestErpState["cls"], text: string, detail: string | null = null, canSend = false, canCheck = false): HarvestErpState => ({ cls, text, detail, canSend, canCheck });
  if (h.legacy) return st("neutral", "Histórico: no va al ERP");
  if (!s || s.ingMode === null) return st("rojo", "No va al ERP", "Falta ejecutar la migración 0049_cosecha_ingreso_erp.sql en Supabase");
  const mode = s.ingMode;
  const modeNote = mode === "vista_previa"
    ? "El envío de cosechas está en vista previa: no escribe en el ERP. Actívalo en Ajustes › Cosecha en el ERP"
    : mode === "apagado" ? "El envío de cosechas está apagado (Ajustes › Cosecha en el ERP)" : null;
  if (!r) {
    if (h.voided_at) return st("neutral", "Anulada: no va al ERP");
    if (h.cost == null) return st("rojo", "No entró al ERP", "La cosecha no tiene costo: revisa su valoración en la corrida", mode === "activo");
    return st("rojo", "No entró al ERP", "No está en la bitácora del ERP (se registró antes de la migración 0049 o falló al entrar)" + (modeNote ? `. ${modeNote}` : ""), mode === "activo");
  }
  const doc = [r.erp_tran, r.erp_num_sec && `n.º ${r.erp_num_sec}`, r.erp_num_comp != null && `comprobante ${r.erp_num_comp}`].filter(Boolean).join(" · ");
  switch (r.status) {
    case "enviado": case "existia":
      return st("verde", `En el ERP: ${doc}`, null, false, r.erp_num_comp != null);
    case "error":
      return st("rojo", "Error al enviar al ERP", (r.message ?? "Sin detalle") + (modeNote ? `. ${modeNote}` : ""), mode === "activo");
    case "anulado":
      return st("neutral", r.erp_voided_at ? `Anulada también en el ERP${doc ? `: ${doc}` : ""}` : "Anulada antes de enviarse al ERP");
    default:
      return modeNote
        ? st(mode === "apagado" ? "neutral" : "amarillo", "No se envió al ERP", modeNote)
        : st("amarillo", "Pendiente de enviar al ERP", r.message, true);
  }
}

/**
 * Envía (o reintenta) una cosecha al ERP en ese momento y devuelve el resultado en palabras. Si no estaba en la
 * bitácora (registrada antes de 0049), la pone con erp_inv_harvest_enqueue (0050). No lanza errores.
 */
export async function sendHarvestToErp(
  db: Db,
  companyId: string,
  harvestId: string,
  cedula: string | null = null,
  fetchImpl: typeof fetch = fetch,
  connectionId?: string | null,
): Promise<{ ok: boolean; sent: boolean; message: string }> {
  try {
    const s = await invSettings(db, companyId, connectionId);
    if (!s || s.ingMode === null) return { ok: false, sent: false, message: "Falta ejecutar la migración 0049_cosecha_ingreso_erp.sql en Supabase" };
    if (s.ingMode === "apagado") return { ok: false, sent: false, message: "El envío de cosechas al ERP está apagado (Ajustes › ERP)" };
    if (s.ingMode === "vista_previa") return { ok: false, sent: false, message: "El envío de cosechas está en vista previa y no escribe en el ERP: actívalo en Ajustes › ERP" };
    let { data: row } = await db
      .from("erp_inventory_sync")
      .select("id, status, connection_id")
      .eq("company_id", companyId)
      .eq("harvest_id", harvestId)
      .maybeSingle();
    if (!row) {
      const { data: id, error } = await db.rpc("erp_inv_harvest_enqueue", { p_harvest: harvestId });
      if (error) {
        return { ok: false, sent: false, message: error.code === "PGRST202" || error.code === "42883"
          ? "La cosecha no está en la bitácora del ERP: ejecuta la migración 0050_cosecha_erp_estado.sql en Supabase y vuelve a enviarla"
          : error.message };
      }
      row = { id: id as string, status: "pendiente", connection_id: connectionId ?? null };
    }
    const syncRow = row as { id: string; status: string; connection_id?: string | null };
    if (connectionId && syncRow.connection_id && syncRow.connection_id !== connectionId) {
      await assertConnectionMatch({
        db,
        companyId,
        module: "cosechas",
        action: "sendHarvestToErp",
        entityType: "erp_inventory_sync",
        entityId: syncRow.id,
        recordConnectionId: syncRow.connection_id,
        targetConnectionId: connectionId,
        activeConnectionId: connectionId,
      });
    }
    if (syncRow.status === "enviado" || syncRow.status === "existia") return { ok: true, sent: true, message: "Ya está en el ERP" };
    if (syncRow.status === "anulado") return { ok: false, sent: false, message: "La cosecha está anulada en la bitácora del ERP" };
    const r = await syncIssues(db, companyId, { syncId: syncRow.id, cedula, connectionId: connectionId ?? syncRow.connection_id ?? null }, fetchImpl);
    const one = r.resultados[0];
    if (!one) return { ok: false, sent: false, message: r.message };
    const ok = one.estado === "enviado" || one.estado === "existia";
    return { ok, sent: ok, message: ok ? one.mensaje || "Grabada en el ERP" : one.mensaje };
  } catch (e) {
    return { ok: false, sent: false, message: isErpFirewallError(e) ? e.message : `No se pudo enviar al ERP: ${(e as Error)?.message ?? "error desconocido"}` };
  }
}

/** Texto del comprobante leído en el ERP. */
export function erpDocText(e: Pick<EgresoCosto, "num_comp" | "encontrado" | "estado" | "total" | "lineas">, tran: string): string {
  if (!e.encontrado) return `El comprobante ${e.num_comp} de la transacción ${tran} no está en el ERP con la referencia de esta cosecha`;
  const estado = e.estado ? ERP_DOC_ESTADO[e.estado] ?? `estado «${e.estado}»` : "sin estado";
  const cant = e.lineas.reduce((a, l) => a + (Number.isFinite(l.cantidad) ? l.cantidad : 0), 0);
  const total = e.total != null && Number.isFinite(e.total) ? `, USD ${e.total.toLocaleString("es-EC", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : "";
  return `Comprobante ${e.num_comp} (${tran}) en el ERP: ${estado}${cant ? `, ${cant.toLocaleString("es-EC", { maximumFractionDigits: 2 })} lb` : ""}${total}`;
}

/** Lee en el ERP (solo lectura) el comprobante 005 de una cosecha y devuelve su estado en palabras. No lanza errores. */
export async function checkHarvestInErp(
  db: Db,
  companyId: string,
  harvestId: string,
  fetchImpl: typeof fetch = fetch,
  connectionId?: string | null,
): Promise<{ ok: boolean; message: string }> {
  try {
    const { data: row } = await db
      .from("erp_inventory_sync")
      .select("id, status, erp_tran, erp_num_comp, reference, connection_id")
      .eq("company_id", companyId)
      .eq("harvest_id", harvestId)
      .maybeSingle();
    const syncRow = row as { id?: string; status: string; erp_tran: string | null; erp_num_comp: number | null; reference: string; connection_id?: string | null } | null;
    if (!syncRow || !(syncRow.status === "enviado" || syncRow.status === "existia") || syncRow.erp_num_comp == null) return { ok: false, message: "La cosecha no tiene comprobante en el ERP" };
    const effectiveConn = connectionId ?? syncRow.connection_id ?? null;
    const { conn, error: connError } = await inventoryConnection(db, companyId, effectiveConn);
    if (connError || !conn) return { ok: false, message: connError ?? "Falta configurar la conexión del ERP en Ajustes › ERP" };
    if (effectiveConn || conn.connection_id || syncRow.connection_id) {
      await assertConnectionMatch({
        db,
        companyId,
        module: "cosechas",
        action: "checkHarvestInErp",
        entityType: "erp_inventory_sync",
        entityId: syncRow.id ?? null,
        recordConnectionId: syncRow.connection_id,
        targetConnectionId: conn.connection_id ?? effectiveConn,
        activeConnectionId: connectionId ?? null,
      });
    }
    const tran = syncRow.erp_tran ?? "005";
    const pedido = costosParams({ empresa: conn.erp_company, transaccion: tran, egresos: [{ num_comp: syncRow.erp_num_comp, referencia: syncRow.reference }] });
    if (typeof pedido === "string") return { ok: false, message: pedido };
    const r = await callErp(conn, "/v1/costos-movimientos", pedido, (c) => costosEgresos(c, pedido), fetchImpl, OLD_AGENT_COSTS);
    if (!r.ok) return { ok: false, message: r.message };
    const e = ((r.body as { egresos?: EgresoCosto[] }).egresos ?? [])[0];
    if (!e) return { ok: false, message: "El ERP no devolvió el comprobante" };
    return { ok: e.encontrado && e.estado !== "0", message: erpDocText(e, tran) };
  } catch (e) {
    return { ok: false, message: isErpFirewallError(e) ? e.message : `No se pudo consultar el ERP: ${(e as Error)?.message ?? "error desconocido"}` };
  }
}

/**
 * Anular un descargo que ya está en el ERP: lo anula primero allá (solo si sigue pendiente de contabilizar) y deja
 * constancia en la bitácora. Devuelve null si se puede seguir con la anulación en la app, o el motivo para no hacerlo.
 */
export async function voidInErp(
  db: Db,
  companyId: string,
  issueId: string,
  reason: string,
  fetchImpl: typeof fetch = fetch,
  cedula: string | null = null,
  connectionId?: string | null,
): Promise<string | null> {
  const { data: syncId, error } = await db.rpc("erp_inv_void_check", { p_issue: issueId, p_reason: reason });
  if (error) return error.code === "PGRST202" || error.code === "42883" ? null : error.message;
  if (!syncId) return null; // no está en el ERP
  return voidSyncInErp(db, companyId, syncId as string, "descargo", fetchImpl, cedula, connectionId);
}

/**
 * Anular una cosecha que ya está en el ERP como ingreso de producción (0049): la anula primero allá (solo si sigue
 * pendiente de contabilizar y el camarón no salió de la bodega). null = se puede anular en la app.
 */
export async function voidHarvestInErp(
  db: Db,
  companyId: string,
  harvestId: string,
  reason: string,
  fetchImpl: typeof fetch = fetch,
  cedula: string | null = null,
  connectionId?: string | null,
): Promise<string | null> {
  const { data: syncId, error } = await db.rpc("erp_inv_harvest_void_check", { p_harvest: harvestId, p_reason: reason });
  if (error) return error.code === "PGRST202" || error.code === "42883" ? null : error.message;
  if (!syncId) return null;
  return voidSyncInErp(db, companyId, syncId as string, "cosecha", fetchImpl, cedula, connectionId);
}

async function voidSyncInErp(
  db: Db,
  companyId: string,
  syncId: string,
  source: InvSource,
  fetchImpl: typeof fetch,
  cedula: string | null,
  connectionId?: string | null,
): Promise<string | null> {
  const { data: row } = await db
    .from("erp_inventory_sync")
    .select("erp_tran, erp_num_comp, reference, erp_voided_at, connection_id")
    .eq("id", syncId)
    .maybeSingle();
  const syncRow = row as { erp_tran?: string | null; erp_num_comp?: number | null; reference?: string | null; erp_voided_at?: string | null; connection_id?: string | null } | null;
  if (syncRow?.erp_voided_at) return null;
  const effectiveConn = connectionId ?? syncRow?.connection_id ?? null;
  const s = await invSettings(db, companyId, effectiveConn);
  const ingreso = source === "cosecha";
  if (!s || modeFor(s, source) !== "activo") {
    return ingreso
      ? "Esta cosecha está en el ERP y el envío de la cosecha no está activo (Ajustes › ERP): actívalo para anularla allá"
      : "Este descargo está en el ERP y el envío al ERP no está activo (Ajustes › ERP): actívalo para anularlo allá";
  }
  const { conn, error: connError } = await inventoryConnection(db, companyId, effectiveConn);
  if (connError || !conn) return connError ?? "Falta configurar la conexión del ERP en Ajustes › ERP";
  if (effectiveConn || conn.connection_id || syncRow?.connection_id) {
    try {
      await assertConnectionMatch({
        db,
        companyId,
        module: "inventario_erp",
        action: ingreso ? "voidHarvestInErp" : "voidInErp",
        entityType: "erp_inventory_sync",
        entityId: syncId,
        recordConnectionId: syncRow?.connection_id,
        targetConnectionId: conn.connection_id ?? effectiveConn,
        activeConnectionId: connectionId ?? null,
      });
    } catch (e) {
      return isErpFirewallError(e) ? e.message : String(e);
    }
  }
  const pedido = anularParams({
    empresa: conn.erp_company, modo: "activo", tipo: ingreso ? "ingreso" : "egreso", transaccion: syncRow?.erp_tran ?? (ingreso ? s.ingTran : s.tran),
    num_comp: syncRow?.erp_num_comp, referencia: syncRow?.reference, cedula,
  });
  if (typeof pedido === "string") return pedido;
  const r = await sendAnular(conn, pedido, fetchImpl);
  if (!r.ok) return `No se pudo anular en el ERP: ${r.message}`;
  const voidArgs = effectiveConn
    ? { p_company: companyId, p_sync: syncId, p_result: r.r, p_connection: effectiveConn }
    : { p_company: companyId, p_sync: syncId, p_result: r.r };
  await db.rpc("erp_inv_voided", voidArgs);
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
type Target = { sync_id: string; connection_id?: string | null; transaccion: string; num_comp: number; referencia: string };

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
 * Relee en el ERP el costo de los egresos que grabó la app en la conexión indicada y trae los cambios.
 * Protegido por Firewall Lógico ERP. No lanza errores.
 */
export async function checkErpCosts(
  db: Db,
  companyId: string,
  opts: { force?: boolean; connectionId?: string | null } = {},
  fetchImpl: typeof fetch = fetch,
): Promise<CostCheck> {
  const connOpt = opts.connectionId ?? null;
  const base: CostCheck = { ok: true, ran: false, message: "", revisados: 0, cambiados: 0, lineas: 0, alertas: 0, avisos: [] };
  const st = connOpt
    ? await db.from("erp_connection_settings").select("erp_inv_mode, erp_cost_checked_at").eq("company_id", companyId).eq("connection_id", connOpt).maybeSingle()
    : await db.from("inventory_settings").select("erp_inv_mode, erp_cost_checked_at").eq("company_id", companyId).maybeSingle();
  if (st.error) return { ...base, ok: false, message: "Falta ejecutar la migración 0044_costo_erp_recalculado.sql en Supabase" };
  if ((st.data?.erp_inv_mode as InvMode | undefined) === "apagado") return { ...base, message: "El envío de descargos al ERP está apagado" };
  if (!opts.force && !costCheckDue(st.data?.erp_cost_checked_at as string | null | undefined)) return { ...base, message: "Revisado hace poco" };

  const targetArgs = connOpt ? { p_company: companyId, p_connection: connOpt } : { p_company: companyId };
  const { data, error } = await db.rpc("erp_inv_cost_targets", targetArgs);
  if (error) return { ...base, ok: false, message: error.code === "PGRST202" ? "Falta ejecutar la migración 0044_costo_erp_recalculado.sql en Supabase" : error.message };
  const targets = (data ?? []) as Target[];
  const { conn, error: connError } = targets.length ? await inventoryConnection(db, companyId, connOpt) : { conn: null, error: undefined };
  if (targets.length && (connError || !conn)) return { ...base, ok: false, message: connError ?? "Falta configurar la conexión del ERP en Ajustes › ERP" };

  if (targets.length && (connOpt || conn?.connection_id || targets.some((t) => t.connection_id))) {
    try {
      await assertBatchConnectionMatch(
        {
          db,
          companyId,
          module: "inventario_erp",
          action: "checkErpCosts",
          entityType: "erp_inventory_sync",
          targetConnectionId: conn?.connection_id ?? connOpt,
          activeConnectionId: connOpt,
        },
        targets.map((t) => ({ id: t.sync_id, connection_id: t.connection_id })),
      );
    } catch (e) {
      return { ...base, ok: false, message: isErpFirewallError(e) ? e.message : String(e) };
    }
  }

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

  const applyArgs = connOpt
    ? { p_company: companyId, p_egresos: read, p_connection: connOpt }
    : { p_company: companyId, p_egresos: read };
  const applied = await db.rpc("erp_inv_cost_apply", applyArgs);
  if (applied.error) return { ...base, ok: false, message: applied.error.message };
  const a = applied.data as { revisados: number; cambiados: number; lineas: number; alertas: number; avisos: string[] };
  const out = { ...base, ran: true, revisados: a.revisados, cambiados: a.cambiados, lineas: a.lineas, alertas: a.alertas, avisos: a.avisos ?? [] };
  return { ...out, ok: a.alertas === 0, message: costCheckMessage(out) };
}
