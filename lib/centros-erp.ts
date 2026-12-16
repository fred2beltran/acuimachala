// Centros de costo de la app → ERP (tabla saeccosn). Corre solo en el servidor de la app.
// La bitácora (erp_cost_center_sync, migración 0041) se llena sola al crear camaroneras, piscinas,
// pre-criaderos y corridas. Aquí se envía lo pendiente por la conexión de Bodega › Ajustes (agente o directa),
// con las consultas fijas de agente/centros-costo.mjs: solo INSERT de lo que falta, nunca UPDATE ni DELETE.
import { Client } from "pg";
import { centrosCosto, centrosParams } from "@/agente/centros-costo.mjs";
import type { FilaCentro, PedidoCentros, ResultadoCentro } from "@/agente/centros-costo.mjs";
import { describePgError, type SslMode } from "./conexiones";
import { describeAgentResponse } from "./conexiones-agente";
import { decryptSecret } from "./conexiones-cifrado";
import { assertBatchConnectionMatch, isErpFirewallError } from "./erp-firewall";
import { inventoryConnection } from "./inventario-erp";
import type { supabaseServer } from "./supabase/server";

type Db = Awaited<ReturnType<typeof supabaseServer>>;

export type SyncMode = "apagado" | "vista_previa" | "activo";
export const MODE_LABEL: Record<SyncMode, string> = {
  apagado: "Apagado",
  vista_previa: "Vista previa (no escribe en el ERP)",
  activo: "Activo (crea en el ERP)",
};
export type SyncStatus = "pendiente" | "enviado" | "existia" | "conflicto" | "error" | "anulado";
export const STATUS_LABEL: Record<SyncStatus | "se_crearia", { text: string; cls: string }> = {
  pendiente: { text: "Pendiente", cls: "amarillo" },
  se_crearia: { text: "Se crearía", cls: "amarillo" },
  enviado: { text: "Creado en el ERP", cls: "verde" },
  existia: { text: "Ya estaba en el ERP", cls: "verde" },
  conflicto: { text: "Existe con otros datos", cls: "rojo" },
  error: { text: "Error", cls: "rojo" },
  anulado: { text: "Anulado", cls: "neutral" },
};

export type SyncRow = {
  id: string; connection_id?: string | null; code: string; parent_code: string; name: string; level: number; movement: number; start_date: string | null;
  status: SyncStatus; message: string | null; created_cedula: string | null; created_at: string; attempts: number;
  last_try_at: string | null; sent_at: string | null; erp_order: number | null;
};

type Conn = NonNullable<Awaited<ReturnType<typeof inventoryConnection>>["conn"]>;

/** Filas de la bitácora tal como van al ERP. Sin cédula de quien lo creó, el usuario es «0» (como las filas antiguas del ERP). */
export function toFilas(rows: Pick<SyncRow, "code" | "parent_code" | "name" | "level" | "movement" | "start_date" | "created_cedula">[], cedula?: string | null): FilaCentro[] {
  return rows.map((r) => ({
    codigo: r.code, padre: r.parent_code, nombre: r.name, nivel: r.level, movimiento: r.movement,
    inicio: r.start_date, usuario: r.created_cedula || cedula || "0",
  }));
}

export type SendResult = { ok: true; resultados: ResultadoCentro[] } | { ok: false; message: string };

const OLD_AGENT = "El agente es de una versión anterior: actualízalo a la 1.5 (agente/actualizar.ps1) para crear centros de costo";
const sslOption = (mode: SslMode | null) => (!mode || mode === "disable" ? false : mode === "require" ? { rejectUnauthorized: true } : { rejectUnauthorized: false });

function erpMessage(code: string | undefined, message: string, host: string): string {
  if (code === "42501") return "El usuario del ERP de la conexión no tiene permiso para insertar en saeccosn";
  if (code === "42P01") return "El ERP no tiene la tabla saeccosn";
  if (code === "23505") return "Otro usuario creó el mismo código en el ERP al mismo tiempo: vuelve a intentar";
  return describePgError({ code, message }, host);
}

/** Manda el pedido al ERP por el agente o directo. No lanza errores: los devuelve como mensaje. */
export async function sendCentros(conn: Conn, pedido: PedidoCentros, fetchImpl: typeof fetch = fetch): Promise<SendResult> {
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
      res = await fetchImpl(`${conn.agent_url.replace(/\/+$/, "")}/v1/centros-costo`, {
        method: "POST", headers, redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(25000),
        body: JSON.stringify({
          host: conn.host, port: conn.port, database: conn.database_name, user: conn.username, password, ssl_mode: conn.ssl_mode, ...pedido,
        }),
      });
    } catch (e) {
      return { ok: false, message: (e as Error)?.name === "TimeoutError" ? "El agente no respondió a tiempo" : "No se pudo llegar al agente: revisa el túnel" };
    }
    if (res.status >= 300 && res.status < 400) return { ok: false, message: "Cloudflare Access pidió iniciar sesión: falta el service token" };
    const body = await res.json().catch(() => null);
    if (res.status === 200 && body?.ok && Array.isArray(body.resultados)) return { ok: true, resultados: body.resultados };
    if (res.status === 404 && body?.error === "ruta") return { ok: false, message: OLD_AGENT };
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
    const r = await centrosCosto(client, pedido);
    return r.ok ? r : { ok: false, message: erpMessage(r.code, r.message, conn.host) };
  } catch (e) {
    return { ok: false, message: describePgError(e, conn.host) };
  } finally {
    await client.end().catch(() => {});
  }
}

export type SyncSummary = {
  ok: boolean; mode: SyncMode; message: string; preview: boolean; total: number;
  resultados: (ResultadoCentro & { nombre: string; padre: string; nivel: number; movimiento: number; inicio: string | null; usuario: string })[];
};

/** Modo de envío de la conexión ERP (null si falta la migración 0041). */
export async function syncMode(db: Db, companyId: string, connectionId?: string | null): Promise<SyncMode | null> {
  if (connectionId) {
    const res = await db
      .from("erp_connection_settings")
      .select("erp_cc_mode")
      .eq("company_id", companyId)
      .eq("connection_id", connectionId)
      .maybeSingle();
    if (!res.error) return ((res.data?.erp_cc_mode as SyncMode | undefined) ?? "vista_previa");
  }
  const { data, error } = await db.from("inventory_settings").select("erp_cc_mode").eq("company_id", companyId).maybeSingle();
  if (error) return null;
  return ((data?.erp_cc_mode as SyncMode | undefined) ?? "vista_previa");
}

export function countBy(rs: { estado: string }[]) {
  const c: Record<string, number> = {};
  for (const r of rs) c[r.estado] = (c[r.estado] ?? 0) + 1;
  return c;
}

function summaryText(rs: { estado: string }[], preview: boolean): string {
  const c = countBy(rs);
  const parts = [
    c.se_crearia && `${c.se_crearia} se crearían`,
    c.enviado && `${c.enviado} creados en el ERP`,
    c.existia && `${c.existia} ya estaban`,
    c.conflicto && `${c.conflicto} existen con otros datos`,
    c.error && `${c.error} con error`,
  ].filter(Boolean);
  return (preview ? "Vista previa, sin escribir en el ERP: " : "") + (parts.join(", ") || "nada que enviar");
}

/**
 * Envía al ERP los centros pendientes de la conexión indicada (o la default si no se especifica).
 * Con `preview` (o si el modo es vista previa y se pide a mano) corre en solo lectura y no cambia la bitácora.
 * Protegido por Firewall Lógico ERP: ningún centro de una conexión puede enviarse a otra BD ERP.
 */
export async function syncCostCenters(
  db: Db,
  companyId: string,
  opts: { preview?: boolean; cedula?: string | null; connectionId?: string | null } = {},
  fetchImpl: typeof fetch = fetch,
): Promise<SyncSummary> {
  const connOpt = opts.connectionId ?? null;
  const mode = await syncMode(db, companyId, connOpt);
  const base = { preview: !!opts.preview, total: 0, resultados: [] };
  if (mode === null) return { ...base, ok: false, mode: "apagado", message: "Falta ejecutar la migración 0041_centros_costo_erp.sql en Supabase" };
  if (mode === "apagado") return { ...base, ok: true, mode, message: "El envío de centros de costo al ERP está apagado" };
  const preview = !!opts.preview || mode !== "activo";
  if (!opts.preview && mode !== "activo") return { ...base, ok: true, mode, message: "Modo vista previa: no se escribió en el ERP" };

  const pendingArgs = connOpt ? { p_company: companyId, p_connection: connOpt } : { p_company: companyId };
  const { data, error } = await db.rpc("erp_cc_pending", pendingArgs);
  if (error) return { ...base, ok: false, mode, message: error.message };
  const rows = (data ?? []) as SyncRow[];
  if (rows.length === 0) return { ...base, preview, ok: true, mode, message: "No hay centros de costo pendientes" };

  const { conn, error: connError } = await inventoryConnection(db, companyId, connOpt);
  if (connError || !conn) return { ...base, preview, total: rows.length, ok: false, mode, message: connError ?? "Falta configurar la conexión del ERP en Ajustes › ERP" };

  const targetConnId = conn.connection_id ?? connOpt;
  if (connOpt || conn.connection_id || rows.some((r) => r.connection_id)) {
    try {
      await assertBatchConnectionMatch(
        {
          db,
          companyId,
          module: "centros_erp",
          action: "syncCostCenters",
          entityType: "erp_cost_center_sync",
          targetConnectionId: targetConnId,
          activeConnectionId: connOpt,
        },
        rows,
      );
    } catch (e) {
      return { ...base, preview, total: rows.length, ok: false, mode, message: isErpFirewallError(e) ? e.message : String(e) };
    }
  }

  const filas = toFilas(rows, opts.cedula);
  const pedido = centrosParams({ empresa: conn.erp_company, sucursal: conn.erp_branch, modo: preview ? "vista_previa" : "activo", filas });
  if (typeof pedido === "string") return { ...base, preview, total: rows.length, ok: false, mode, message: pedido };

  const r = await sendCentros(conn, pedido, fetchImpl);
  if (!r.ok) {
    if (!preview) {
      const failArgs = connOpt
        ? { p_company: companyId, p_message: r.message, p_connection: connOpt }
        : { p_company: companyId, p_message: r.message };
      await db.rpc("erp_cc_failed", failArgs);
    }
    return { ...base, preview, total: rows.length, ok: false, mode, message: r.message };
  }
  if (!preview) {
    const resArgs = connOpt
      ? { p_company: companyId, p_results: r.resultados, p_connection: connOpt }
      : { p_company: companyId, p_results: r.resultados };
    const { error: saveError } = await db.rpc("erp_cc_result", resArgs);
    if (saveError) return { ...base, preview, total: rows.length, ok: false, mode, message: `El ERP respondió, pero no se pudo guardar el resultado: ${saveError.message}` };
  }
  const byCode = new Map(pedido.filas.map((f) => [f.codigo, f]));
  const resultados = r.resultados.map((x) => {
    const f = byCode.get(x.codigo)!;
    return { ...x, nombre: f.nombre, padre: f.padre, nivel: f.nivel, movimiento: f.movimiento, inicio: f.inicio, usuario: f.usuario };
  });
  const bad = resultados.some((x) => x.estado === "error" || x.estado === "conflicto");
  return { ok: !bad, mode, preview, total: rows.length, resultados, message: summaryText(resultados, preview) };
}

/**
 * Después de crear una camaronera, piscina o corrida: el árbol de centros es único y se replica
 * en TODAS las conexiones de la empresa (AZ y PL). Aquí se intenta enviar los pendientes a cada
 * conexión cuyo modo esté en «activo» (protegido por Firewall por conexión). Nunca falla.
 */
export async function pushCostCentersAfterChange(db: Db, companyId: string, connectionId?: string | null): Promise<void> {
  try {
    if (connectionId) {
      await syncCostCenters(db, companyId, { connectionId });
      return;
    }
    const { data, error } = await db
      .from("erp_connection_settings")
      .select("connection_id")
      .eq("company_id", companyId)
      .eq("erp_cc_mode", "activo");
    if (!error && Array.isArray(data) && data.length > 0) {
      for (const row of data as { connection_id: string }[]) {
        await syncCostCenters(db, companyId, { connectionId: row.connection_id });
      }
      return;
    }
    if (error) await syncCostCenters(db, companyId);
  } catch {
    // El resultado (o el error) queda en la bitácora; la acción del usuario no se detiene por el ERP.
  }
}
