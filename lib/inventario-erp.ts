// Inventario del ERP para el descargo de alimento. Corre solo en el servidor de la app.
// Usa la conexión elegida en Bodega › Ajustes: por el agente (túnel) o directa.
// La consulta es FIJA y de solo lectura (la de la empresa, tal cual): solo viajan empresa, sucursal, bodega y códigos.
import { Client } from "pg";
import { describePgError, type SslMode } from "./conexiones";
import { describeAgentResponse } from "./conexiones-agente";
import { decryptSecret } from "./conexiones-cifrado";
import { assertConnectionMatch, isErpFirewallError } from "./erp-firewall";
import { unitFromErp, type StockItem } from "./bodega";
import type { supabaseServer } from "./supabase/server";

type Db = Awaited<ReturnType<typeof supabaseServer>>;

/** Igual a INVENTARIO_SQL de agente/agente.mjs (una prueba lo revisa). */
export const INVENTARIO_SQL = `
SELECT
    pb.prbo_cod_prod   AS codigo,
    p.prod_nom_prod    AS producto,
    p.prod_cod_barra   AS codigo_barras,
    l.linp_des_linp    AS linea,
    g.grpr_des_grpr    AS grupo,
    c.cate_nom_cate    AS categoria,
    m.marc_des_marc    AS marca,
    u.unid_nom_unid    AS unidad,
    pb.prbo_cod_bode   AS bodega,
    pb.prbo_dis_prod   AS stock_actual,
    pb.prbo_uco_prod   AS costo_promedio_actual
FROM saeprbo pb
INNER JOIN saeprod p
        ON p.prod_cod_prod = pb.prbo_cod_prod
       AND p.prod_cod_empr = pb.prbo_cod_empr
       AND p.prod_cod_sucu = pb.prbo_cod_sucu
LEFT JOIN saelinp l
       ON l.linp_cod_linp = p.prod_cod_linp
      AND l.linp_cod_empr = p.prod_cod_empr
LEFT JOIN saegrpr g
       ON g.grpr_cod_grpr = p.prod_cod_grpr
      AND g.grpr_cod_empr = p.prod_cod_empr
LEFT JOIN saecate c
       ON c.cate_cod_cate = p.prod_cod_cate
      AND c.cate_cod_empr = p.prod_cod_empr
LEFT JOIN saemarc m
       ON m.marc_cod_marc = p.prod_cod_marc
      AND m.marc_cod_empr = p.prod_cod_empr
LEFT JOIN saeunid u
       ON u.unid_cod_unid = pb.prbo_cod_unid
      AND u.unid_cod_empr = pb.prbo_cod_empr
WHERE pb.prbo_cod_empr = $1
  AND pb.prbo_cod_sucu = $2
  AND pb.prbo_cod_bode = $3
  AND pb.prbo_est_prod = '1'
  AND pb.prbo_dis_prod <> 0
ORDER BY p.prod_nom_prod`;

export type ErpRow = {
  codigo: string; producto: string; codigo_barras?: string | null; unidad?: string | null; linea: string | null; grupo: string | null; categoria: string | null;
  marca: string | null; bodega: string | null; stock_actual: number | null; costo_promedio_actual?: number | null;
};
export type InventoryResult = { ok: true; items: ErpRow[] } | { ok: false; message: string };
export type InventoryQuery = { empresa: string; sucursal: string; bodega: string; codigos?: string[] };

type Conn = {
  connection_id?: string | null; connection_code?: string | null;
  erp_company: string; erp_branch: string; confirm_limit_usd: number | null; mode: string | null; host: string | null; port: number | null;
  database_name: string | null; username: string | null; password_enc: string | null; ssl_mode: SslMode | null; agent_url: string | null;
  agent_key_enc: string | null; cf_access_client_id: string | null; cf_access_secret_enc: string | null;
};

/** Ajustes y credenciales de la conexión ERP solicitada (o la default si no se especifica). */
export async function inventoryConnection(db: Db, companyId: string, connectionId?: string | null): Promise<{ conn: Conn | null; error?: string }> {
  const args = connectionId ? { p_company: companyId, p_connection: connectionId } : { p_company: companyId };
  const { data, error } = await db.rpc("inventory_connection", args);
  if (error) return { conn: null, error: error.code === "PGRST202" || error.code === "42883" ? "Falta ejecutar la migración 0018_descargo_alimento.sql en Supabase" : error.message };
  const row = (data as Conn[] | null)?.[0] ?? null;
  return { conn: row ? { ...row, confirm_limit_usd: row.confirm_limit_usd == null ? null : Number(row.confirm_limit_usd) } : null };
}

const sslOption = (mode: SslMode | null) => (!mode || mode === "disable" ? false : mode === "require" ? { rejectUnauthorized: true } : { rejectUnauthorized: false });
const numOrNull = (v: unknown) => (v == null ? null : Number(v));
const txtOrNull = (v: unknown) => (v == null ? null : String(v).trim() || null);
const toRow = (x: any): ErpRow => ({
  ...x, codigo: String(x.codigo ?? "").trim(), bodega: txtOrNull(x.bodega), unidad: x.unidad ?? null, codigo_barras: txtOrNull(x.codigo_barras),
  stock_actual: numOrNull(x.stock_actual), costo_promedio_actual: numOrNull(x.costo_promedio_actual),
});
const onlyCodes = (rows: ErpRow[], codigos?: string[]) => (codigos ? rows.filter((r) => codigos.includes(r.codigo)) : rows);

const OLD_AGENT = "El agente es de una versión anterior: actualízalo a la 1.3 (agente/actualizar.ps1)";

/** Lee el inventario de una bodega del ERP. */
export async function readInventory(conn: Conn, q: InventoryQuery, fetchImpl: typeof fetch = fetch): Promise<InventoryResult> {
  if (!conn.host || !conn.password_enc) return { ok: false, message: "Elige la conexión del ERP en Bodega › Ajustes" };
  let password: string;
  try { password = decryptSecret(conn.password_enc); } catch (e) { return { ok: false, message: (e as Error).message }; }
  const values = [q.empresa, q.sucursal, q.bodega];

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
      res = await fetchImpl(`${conn.agent_url.replace(/\/+$/, "")}/v1/inventario`, {
        method: "POST", headers, redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(20000),
        body: JSON.stringify({
          host: conn.host, port: conn.port, database: conn.database_name, user: conn.username, password, ssl_mode: conn.ssl_mode,
          empresa: q.empresa, sucursal: q.sucursal, bodega: q.bodega, codigos: q.codigos ?? null,
        }),
      });
    } catch (e) {
      return { ok: false, message: (e as Error)?.name === "TimeoutError" ? "El agente no respondió a tiempo" : "No se pudo llegar al agente: revisa el túnel" };
    }
    if (res.status >= 300 && res.status < 400) return { ok: false, message: "Cloudflare Access pidió iniciar sesión: falta el service token" };
    const body = await res.json().catch(() => null);
    if (res.status === 200 && body?.ok && Array.isArray(body.items)) {
      // El agente 1.2 o anterior corre otra consulta (sin costo y con saldo 0).
      if (body.items.length && !("costo_promedio_actual" in body.items[0])) return { ok: false, message: OLD_AGENT };
      return { ok: true, items: onlyCodes(body.items.map(toRow), q.codigos) };
    }
    if (res.status === 404 && body?.error === "ruta") return { ok: false, message: OLD_AGENT };
    if (res.status === 200 && body?.ok === false && body.code === "42P01") return { ok: false, message: "El ERP no tiene las tablas de inventario esperadas (saeprod, saeprbo)" };
    return { ok: false, message: describeAgentResponse(res.status, body, conn.host).message };
  }

  const client = new Client({
    host: conn.host, port: conn.port ?? 5432, database: conn.database_name ?? undefined, user: conn.username ?? undefined, password,
    ssl: sslOption(conn.ssl_mode), connectionTimeoutMillis: 8000, query_timeout: 15000, statement_timeout: 15000, application_name: "acuimachala",
  });
  client.on("error", () => {});
  try {
    await client.connect();
    await client.query("BEGIN READ ONLY");
    const r = await client.query(INVENTARIO_SQL, values);
    await client.query("COMMIT");
    return { ok: true, items: onlyCodes(r.rows.map(toRow), q.codigos) };
  } catch (e) {
    return { ok: false, message: describePgError(e, conn.host) };
  } finally {
    await client.end().catch(() => {});
  }
}

/** Productos tal como los da el ERP: stock disponible, unidad y costo promedio, sin convertir ni ajustar. */
export function mergeStock(rows: ErpRow[]): StockItem[] {
  return rows.map((r) => ({
    code: r.codigo, name: (r.producto ?? r.codigo).trim(), line: r.linea, group: r.grupo, category: r.categoria, brand: r.marca,
    erpStock: r.stock_actual, ...unitFromErp(r.unidad), unitCost: r.costo_promedio_actual ?? null, barcode: r.codigo_barras?.trim() || null,
  }));
}

/** Stock de una bodega de la app (warehouses.id), leído del ERP de su conexión (con Firewall Lógico). */
export async function loadWarehouseStock(db: Db, companyId: string, warehouseId: string, codigos?: string[], connectionId?: string | null):
  Promise<{ ok: true; items: StockItem[]; limitUsd: number | null } | { ok: false; message: string; limitUsd: number | null }> {
  const [{ conn, error }, wh] = await Promise.all([
    inventoryConnection(db, companyId, connectionId),
    db.from("warehouses").select("erp_code, connection_id").eq("id", warehouseId).eq("company_id", companyId).maybeSingle(),
  ]);
  const limitUsd = conn?.confirm_limit_usd ?? null;
  if (error) return { ok: false, message: error, limitUsd };
  if (!conn) return { ok: false, message: "Falta configurar la conexión del ERP en Ajustes › ERP", limitUsd };
  if (!wh.data) return { ok: false, message: "No se encontró la bodega", limitUsd };
  const whRow = wh.data as { erp_code: string; connection_id?: string | null };
  if (connectionId || conn.connection_id || whRow.connection_id) {
    try {
      await assertConnectionMatch({
        db,
        companyId,
        module: "bodega",
        action: "loadWarehouseStock",
        entityType: "warehouses",
        entityId: warehouseId,
        recordConnectionId: whRow.connection_id,
        targetConnectionId: conn.connection_id ?? connectionId,
        activeConnectionId: connectionId ?? null,
      });
    } catch (e) {
      return { ok: false, message: isErpFirewallError(e) ? e.message : String(e), limitUsd };
    }
  }
  const r = await readInventory(conn, { empresa: conn.erp_company, sucursal: conn.erp_branch, bodega: whRow.erp_code, codigos });
  if (!r.ok) return { ...r, limitUsd };
  return { ok: true, items: mergeStock(r.items), limitUsd };
}
