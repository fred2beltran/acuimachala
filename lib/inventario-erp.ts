// Inventario del ERP para el descargo de alimento. Corre solo en el servidor de la app.
// Usa la conexión elegida en Bodega › Ajustes: por el agente (túnel) o directa.
// La consulta es FIJA y de solo lectura: solo viajan empresa, sucursal, bodega, códigos o un texto.
import { Client } from "pg";
import { describePgError, type SslMode } from "./conexiones";
import { describeAgentResponse } from "./conexiones-agente";
import { decryptSecret } from "./conexiones-cifrado";
import { unitFromErp, type StockItem } from "./bodega";
import type { supabaseServer } from "./supabase/server";

type Db = Awaited<ReturnType<typeof supabaseServer>>;

/** Igual a INVENTARIO_SQL de agente/agente.mjs (una prueba lo revisa). */
export const INVENTARIO_SQL = `
SELECT p.prod_cod_prod::text AS codigo, p.prod_nom_prod AS producto, p.prod_cod_barra::text AS codigo_barras,
       l.linp_des_linp AS linea, g.grpr_des_grpr AS grupo, c.cate_nom_cate AS categoria, m.marc_des_marc AS marca,
       u.unid_nom_unid AS unidad, pb.prbo_cod_bode::text AS bodega, pb.prbo_dis_prod AS stock_actual
  FROM saeprod p
  LEFT JOIN saelinp l ON l.linp_cod_linp = p.prod_cod_linp AND l.linp_cod_empr = p.prod_cod_empr
  LEFT JOIN saegrpr g ON g.grpr_cod_grpr = p.prod_cod_grpr AND g.grpr_cod_empr = p.prod_cod_empr
  LEFT JOIN saecate c ON c.cate_cod_cate = p.prod_cod_cate AND c.cate_cod_empr = p.prod_cod_empr
  LEFT JOIN saemarc m ON m.marc_cod_marc = p.prod_cod_marc AND m.marc_cod_empr = p.prod_cod_empr
  LEFT JOIN saeprbo pb ON pb.prbo_cod_prod = p.prod_cod_prod AND pb.prbo_cod_empr = p.prod_cod_empr
                      AND pb.prbo_cod_sucu = p.prod_cod_sucu AND pb.prbo_est_prod = '1'
  LEFT JOIN saeunid u ON u.unid_cod_unid = pb.prbo_cod_unid AND u.unid_cod_empr = pb.prbo_cod_empr
 WHERE p.prod_cod_empr = $1 AND p.prod_cod_sucu = $2 AND pb.prbo_cod_bode = $3
   AND ($4::text[] IS NULL OR p.prod_cod_prod::text = ANY($4::text[]))
   AND ($5::text IS NULL OR p.prod_cod_prod::text ILIKE $5 || '%' OR p.prod_nom_prod ILIKE '%' || $5 || '%')
 ORDER BY p.prod_nom_prod
 LIMIT 3000`;

export type ErpRow = {
  codigo: string; producto: string; codigo_barras?: string | null; unidad?: string | null; linea: string | null; grupo: string | null; categoria: string | null;
  marca: string | null; bodega: string; stock_actual: number | null;
};
export type InventoryResult = { ok: true; items: ErpRow[] } | { ok: false; message: string };
export type InventoryQuery = { empresa: string; sucursal: string; bodega: string; codigos?: string[] };

type Conn = {
  erp_company: string; erp_branch: string; confirm_limit_usd: number | null; mode: string | null; host: string | null; port: number | null;
  database_name: string | null; username: string | null; password_enc: string | null; ssl_mode: SslMode | null; agent_url: string | null;
  agent_key_enc: string | null; cf_access_client_id: string | null; cf_access_secret_enc: string | null;
};

/** Ajustes de inventario de la empresa (o null si no hay). */
export async function inventoryConnection(db: Db, companyId: string): Promise<{ conn: Conn | null; error?: string }> {
  const { data, error } = await db.rpc("inventory_connection", { p_company: companyId });
  if (error) return { conn: null, error: error.code === "PGRST202" || error.code === "42883" ? "Falta ejecutar la migración 0018_descargo_alimento.sql en Supabase" : error.message };
  const row = (data as Conn[] | null)?.[0] ?? null;
  return { conn: row ? { ...row, confirm_limit_usd: row.confirm_limit_usd == null ? null : Number(row.confirm_limit_usd) } : null };
}

const sslOption = (mode: SslMode | null) => (!mode || mode === "disable" ? false : mode === "require" ? { rejectUnauthorized: true } : { rejectUnauthorized: false });
const toRow = (x: any): ErpRow => ({ ...x, codigo: String(x.codigo).trim(), stock_actual: x.stock_actual == null ? null : Number(x.stock_actual), unidad: x.unidad ?? null, codigo_barras: x.codigo_barras ?? null });

/** Lee el inventario de una bodega del ERP. */
export async function readInventory(conn: Conn, q: InventoryQuery, fetchImpl: typeof fetch = fetch): Promise<InventoryResult> {
  if (!conn.host || !conn.password_enc) return { ok: false, message: "Elige la conexión del ERP en Bodega › Ajustes" };
  let password: string;
  try { password = decryptSecret(conn.password_enc); } catch (e) { return { ok: false, message: (e as Error).message }; }
  const values = [q.empresa, q.sucursal, q.bodega, q.codigos ?? null, null];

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
    if (res.status === 200 && body?.ok && Array.isArray(body.items)) return { ok: true, items: body.items.map(toRow) };
    if (res.status === 404 && body?.error === "ruta") return { ok: false, message: "El agente es de una versión anterior: actualízalo a la 1.2 (carpeta agente/)" };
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
    return { ok: true, items: r.rows.map(toRow) };
  } catch (e) {
    return { ok: false, message: describePgError(e, conn.host) };
  } finally {
    await client.end().catch(() => {});
  }
}

/** Último costo usado en la app por producto (lo único que la app recuerda; el producto es del ERP). */
export type LocalCost = { erp_code: string; unit_cost: number | null };

/** Productos tal como los da el ERP, más lo comprometido y el último costo usado. */
export function mergeStock(rows: ErpRow[], costs: LocalCost[], committed: { item_code: string; qty: number }[]): StockItem[] {
  const cost = new Map(costs.map((l) => [l.erp_code, l.unit_cost]));
  const com = new Map(committed.map((c) => [c.item_code, Number(c.qty)]));
  return rows.map((r) => {
    const c = cost.get(r.codigo);
    return {
      code: r.codigo, name: (r.producto ?? r.codigo).trim(), line: r.linea, group: r.grupo, category: r.categoria, brand: r.marca,
      erpStock: r.stock_actual, committed: com.get(r.codigo) ?? 0, ...unitFromErp(r.unidad),
      unitCost: c == null ? null : Number(c), barcode: r.codigo_barras?.trim() || null,
    };
  });
}

/** Stock de una bodega de la app (warehouses.id): ERP + ajustes locales + comprometido. */
export async function loadWarehouseStock(db: Db, companyId: string, warehouseId: string, codigos?: string[]):
  Promise<{ ok: true; items: StockItem[]; limitUsd: number | null } | { ok: false; message: string; limitUsd: number | null }> {
  const [{ conn, error }, wh, local, committed] = await Promise.all([
    inventoryConnection(db, companyId),
    db.from("warehouses").select("erp_code").eq("id", warehouseId).eq("company_id", companyId).maybeSingle(),
    db.from("feed_items").select("erp_code, unit_cost").eq("company_id", companyId),
    db.rpc("feed_committed", { p_warehouse: warehouseId }),
  ]);
  const limitUsd = conn?.confirm_limit_usd ?? null;
  if (error) return { ok: false, message: error, limitUsd };
  if (!conn) return { ok: false, message: "Falta configurar la conexión del ERP en Bodega › Ajustes", limitUsd };
  if (!wh.data) return { ok: false, message: "No se encontró la bodega", limitUsd };
  const r = await readInventory(conn, { empresa: conn.erp_company, sucursal: conn.erp_branch, bodega: wh.data.erp_code, codigos });
  if (!r.ok) return { ...r, limitUsd };
  return { ok: true, items: mergeStock(r.items, (local.data ?? []) as LocalCost[], (committed.data ?? []) as any[]), limitUsd };
}
