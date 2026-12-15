// Agente de conexiones de Acuimachala.
//
// Corre dentro de la red de la empresa, junto al PostgreSQL del ERP, y se publica por un
// túnel de Cloudflare. La app (en Vercel) no puede llegar a una IP interna; en su lugar llama
// a este agente por HTTPS y el agente abre la conexión dentro de la red.
//
// Seguridad:
//  - Cada pedido lleva "Authorization: Bearer <CLAVE_AGENTE>" (comparación en tiempo constante).
//  - Solo conecta a los servidores de PERMITIR (host:puerto). Nada más de la red queda expuesto.
//  - Escucha por defecto solo en 127.0.0.1: el único que llega es cloudflared en el mismo equipo.
//  - No guarda ni registra contraseñas.
//
// Variables de entorno (o archivo .env junto a este): ver .env.example.
import { createServer } from "node:http";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { anularAsiento, anularParams as anularAsientoParams, asientoParams, consultaParams, consultarAsientos, grabarAsiento } from "./asientos.mjs";
import { centrosCosto, centrosParams } from "./centros-costo.mjs";
import { anularEgreso, anularParams, costosEgresos, costosParams, movimientoInventario, movimientoParams } from "./movimientos-inventario.mjs";

export const VERSION = "1.13.1";

// Lee .env sin dependencias (las variables ya definidas tienen prioridad).
const envFile = join(dirname(fileURLToPath(import.meta.url)), ".env");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
}

const CLAVE = (process.env.CLAVE_AGENTE ?? "").trim();
const PUERTO = Number(process.env.PUERTO ?? 8787);
const ESCUCHAR = process.env.ESCUCHAR ?? "127.0.0.1";
/** "10.100.46.32:54320, otro-servidor:5432" */
export function parseAllowList(text) {
  return new Set(
    String(text ?? "")
      .split(/[,\s]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}
const PERMITIR = parseAllowList(process.env.PERMITIR);

const hash = (s) => createHash("sha256").update(s, "utf8").digest();
export function keyMatches(header, clave) {
  const m = /^Bearer\s+(\S+)$/i.exec(String(header ?? "").trim());
  if (!m || !clave) return false;
  return timingSafeEqual(hash(m[1]), hash(clave));
}

const sslOption = (mode) => (mode === "require" ? { rejectUnauthorized: true } : mode === "no-verify" ? { rejectUnauthorized: false } : false);

async function probar(t) {
  const client = new pg.Client({
    host: t.host,
    port: t.port,
    database: t.database,
    user: t.user,
    password: t.password,
    ssl: sslOption(t.ssl_mode),
    connectionTimeoutMillis: 8000,
    query_timeout: 8000,
    statement_timeout: 8000,
    application_name: "acuimachala-agente",
  });
  client.on("error", () => {});
  try {
    await client.connect();
    const r = await client.query("select current_setting('server_version') as v");
    return { ok: true, version: r.rows[0]?.v ?? "" };
  } catch (e) {
    return { ok: false, code: e?.code ?? "", message: String(e?.message ?? e).slice(0, 300) };
  } finally {
    await client.end().catch(() => {});
  }
}

// Inventario del ERP (Sisconti/SAE): consulta FIJA y de solo lectura. La app manda solo los
// parámetros (empresa, sucursal, bodega y, si hace falta, los códigos a devolver); nunca SQL.
// Es la consulta de la empresa tal cual, con empresa, sucursal y bodega como parámetros.
// La misma consulta está en lib/inventario-erp.ts (modo directo); una prueba revisa que sean iguales.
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

/** Valida y normaliza los parámetros del inventario. Devuelve un texto de error o los parámetros. */
export function inventoryParams(b) {
  const code = (v) => String(v ?? "").trim();
  const empresa = code(b.empresa), sucursal = code(b.sucursal), bodega = code(b.bodega);
  const ok = (v) => /^[A-Za-z0-9._-]{1,20}$/.test(v);
  if (!ok(empresa) || !ok(sucursal) || !ok(bodega)) return "Empresa, sucursal y bodega deben ser códigos cortos";
  let codigos = null;
  if (b.codigos != null) {
    if (!Array.isArray(b.codigos) || b.codigos.length > 500) return "Lista de códigos inválida (hasta 500)";
    codigos = b.codigos.map(code).filter(Boolean).slice(0, 500);
  }
  return { values: [empresa, sucursal, bodega], codigos };
}

/** Filas del ERP como JSON: cantidades y costos como números, códigos como texto. Si se piden códigos, solo esos. */
export function inventoryRows(rows, codigos = null) {
  const num = (v) => (v == null ? null : Number(v));
  const txt = (v) => (v == null ? null : String(v).trim() || null);
  const out = rows.map((x) => ({
    ...x, codigo: String(x.codigo ?? "").trim(), bodega: txt(x.bodega), codigo_barras: txt(x.codigo_barras),
    stock_actual: num(x.stock_actual), costo_promedio_actual: num(x.costo_promedio_actual),
  }));
  if (!codigos) return out;
  const want = new Set(codigos);
  return out.filter((x) => want.has(x.codigo));
}

async function inventario(t, values, codigos = null) {
  const client = new pg.Client({
    host: t.host, port: t.port, database: t.database, user: t.user, password: t.password, ssl: sslOption(t.ssl_mode),
    connectionTimeoutMillis: 8000, query_timeout: 15000, statement_timeout: 15000, application_name: "acuimachala-agente",
  });
  client.on("error", () => {});
  try {
    await client.connect();
    await client.query("BEGIN READ ONLY");
    const r = await client.query(INVENTARIO_SQL, values);
    await client.query("COMMIT");
    return { ok: true, items: inventoryRows(r.rows, codigos) };
  } catch (e) {
    return { ok: false, code: e?.code ?? "", message: String(e?.message ?? e).slice(0, 300) };
  } finally {
    await client.end().catch(() => {});
  }
}

// Usuario del ERP por cédula, para crear la cuenta en la app (versión 1.4): consulta FIJA y de
// solo lectura sobre comercial.usuario (1.4.1). La app manda solo la cédula (10 dígitos); nunca SQL.
// La misma consulta está en lib/registro-erp.ts (modo directo); una prueba revisa que sean iguales.
export const USUARIO_SQL = `
SELECT usuario_user, usuario_nombre, usuario_apellido
FROM comercial.usuario
WHERE empl_cod_empl = $1`;

/** Valida la cédula del pedido. Devuelve un texto de error o la cédula. */
export function cedulaParam(b) {
  const c = String(b?.cedula ?? "").trim();
  return /^\d{10}$/.test(c) ? c : "La cédula debe tener 10 dígitos";
}

/** Filas del ERP como JSON de texto recortado. */
export function usuarioRows(rows) {
  const txt = (v) => (v == null ? null : String(v).trim() || null);
  return rows.map((x) => ({ usuario_user: txt(x.usuario_user), usuario_nombre: txt(x.usuario_nombre), usuario_apellido: txt(x.usuario_apellido) }));
}

async function usuario(t, cedula) {
  const client = new pg.Client({
    host: t.host, port: t.port, database: t.database, user: t.user, password: t.password, ssl: sslOption(t.ssl_mode),
    connectionTimeoutMillis: 8000, query_timeout: 10000, statement_timeout: 10000, application_name: "acuimachala-agente",
  });
  client.on("error", () => {});
  try {
    await client.connect();
    await client.query("BEGIN READ ONLY");
    const r = await client.query(USUARIO_SQL, [cedula]);
    await client.query("COMMIT");
    return { ok: true, items: usuarioRows(r.rows) };
  } catch (e) {
    return { ok: false, code: e?.code ?? "", message: String(e?.message ?? e).slice(0, 300) };
  } finally {
    await client.end().catch(() => {});
  }
}

// Centros de costo (1.5.0): crea en saeccosn los que faltan, o los simula en vista previa. Ver centros-costo.mjs.
async function centros(t, p) {
  const client = new pg.Client({
    host: t.host, port: t.port, database: t.database, user: t.user, password: t.password, ssl: sslOption(t.ssl_mode),
    connectionTimeoutMillis: 8000, query_timeout: 20000, statement_timeout: 20000, application_name: "acuimachala-agente",
  });
  client.on("error", () => {});
  try {
    await client.connect();
    return await centrosCosto(client, p);
  } catch (e) {
    return { ok: false, code: e?.code ?? "", message: String(e?.message ?? e).slice(0, 300) };
  } finally {
    await client.end().catch(() => {});
  }
}

// Egreso de bodega (1.6.0): cabecera saeminv + líneas saedmov, o su vista previa. Ver movimientos-inventario.mjs.
async function egreso(t, p, fn = movimientoInventario) {
  const client = new pg.Client({
    host: t.host, port: t.port, database: t.database, user: t.user, password: t.password, ssl: sslOption(t.ssl_mode),
    connectionTimeoutMillis: 8000, query_timeout: 20000, statement_timeout: 20000, application_name: "acuimachala-agente",
  });
  client.on("error", () => {});
  try {
    await client.connect();
    return await fn(client, p);
  } catch (e) {
    return { ok: false, code: e?.code ?? "", message: String(e?.message ?? e).slice(0, 300) };
  } finally {
    await client.end().catch(() => {});
  }
}

function send(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(text);
}

async function readBody(req, limit = 64 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error("Pedido demasiado grande"), { status: 413 });
    chunks.push(c);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw Object.assign(new Error("JSON inválido"), { status: 400 });
  }
}

/** Datos de conexión comunes a /v1/probar, /v1/inventario, /v1/usuario, /v1/centros-costo y /v1/movimiento-inventario, /v1/anular-movimiento y /v1/costos-movimientos. Devuelve [error, destino]. */
function target(b, permitir) {
  const host = String(b.host ?? "").trim().toLowerCase();
  const port = Number(b.port);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || !b.database || !b.user)
    return [[400, { ok: false, error: "datos", message: "Faltan datos de la conexión" }]];
  if (!permitir.has(`${host}:${port}`))
    return [[403, { ok: false, error: "no-permitido", message: `El agente no tiene permitido conectar a ${host}:${port}. Agrégalo en PERMITIR` }]];
  return [null, { host, port, database: String(b.database), user: String(b.user), password: String(b.password ?? ""), ssl_mode: String(b.ssl_mode ?? "disable") }];
}

export function createAgent({ clave = CLAVE, permitir = PERMITIR, test = probar, inventory = inventario, user = usuario, costCenters = centros, inventoryMove = egreso, inventoryVoid = (t, p) => egreso(t, p, anularEgreso), inventoryCosts = (t, p) => egreso(t, p, costosEgresos), journal = (t, p) => egreso(t, p, grabarAsiento), journalInfo = (t, p) => egreso(t, p, consultarAsientos), journalVoid = (t, p) => egreso(t, p, anularAsiento) } = {}) {
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://agente");
    try {
      if (req.method === "GET" && url.pathname === "/salud") return send(res, 200, { ok: true, agente: "acuimachala", version: VERSION });
      if (!keyMatches(req.headers.authorization, clave)) return send(res, 401, { ok: false, error: "clave", message: "Clave del agente incorrecta" });
      if (req.method === "POST" && url.pathname === "/v1/probar") {
        const b = await readBody(req);
        const [err, t] = target(b, permitir);
        if (err) return send(res, ...err);
        return send(res, 200, await test(t));
      }
      if (req.method === "POST" && url.pathname === "/v1/inventario") {
        const b = await readBody(req);
        const [err, t] = target(b, permitir);
        if (err) return send(res, ...err);
        const p = inventoryParams(b);
        if (typeof p === "string") return send(res, 400, { ok: false, error: "datos", message: p });
        return send(res, 200, await inventory(t, p.values, p.codigos));
      }
      if (req.method === "POST" && url.pathname === "/v1/usuario") {
        const b = await readBody(req);
        const [err, t] = target(b, permitir);
        if (err) return send(res, ...err);
        const c = cedulaParam(b);
        if (!/^\d{10}$/.test(c)) return send(res, 400, { ok: false, error: "datos", message: c });
        return send(res, 200, await user(t, c));
      }
      if (req.method === "POST" && url.pathname === "/v1/centros-costo") {
        const b = await readBody(req, 512 * 1024);
        const [err, t] = target(b, permitir);
        if (err) return send(res, ...err);
        const p = centrosParams(b);
        if (typeof p === "string") return send(res, 400, { ok: false, error: "datos", message: p });
        return send(res, 200, await costCenters(t, p));
      }
      // Egreso (1.6) e ingreso de producción (1.10, cosecha): rutas separadas, para que un agente anterior a la 1.10
      // responda «ruta desconocida» y nunca grabe una cosecha como egreso.
      if (req.method === "POST" && (url.pathname === "/v1/movimiento-inventario" || url.pathname === "/v1/ingreso-inventario")) {
        const b = await readBody(req, 256 * 1024);
        const [err, t] = target(b, permitir);
        if (err) return send(res, ...err);
        const p = movimientoParams({ ...b, tipo: url.pathname === "/v1/ingreso-inventario" ? "ingreso" : "egreso" });
        if (typeof p === "string") return send(res, 400, { ok: false, error: "datos", message: p });
        return send(res, 200, await inventoryMove(t, p));
      }
      if (req.method === "POST" && (url.pathname === "/v1/anular-movimiento" || url.pathname === "/v1/anular-ingreso")) {
        const b = await readBody(req);
        const [err, t] = target(b, permitir);
        if (err) return send(res, ...err);
        const p = anularParams({ ...b, tipo: url.pathname === "/v1/anular-ingreso" ? "ingreso" : "egreso" });
        if (typeof p === "string") return send(res, 400, { ok: false, error: "datos", message: p });
        return send(res, 200, await inventoryVoid(t, p));
      }
      if (req.method === "POST" && url.pathname === "/v1/costos-movimientos") {
        const b = await readBody(req, 256 * 1024);
        const [err, t] = target(b, permitir);
        if (err) return send(res, ...err);
        const p = costosParams(b);
        if (typeof p === "string") return send(res, 400, { ok: false, error: "datos", message: p });
        return send(res, 200, await inventoryCosts(t, p));
      }
      // Diario contable (1.11): asiento en saeasto + saedasi. Ver asientos.mjs.
      if (req.method === "POST" && url.pathname === "/v1/asiento") {
        const b = await readBody(req, 2 * 1024 * 1024);
        const [err, t] = target(b, permitir);
        if (err) return send(res, ...err);
        const p = asientoParams(b);
        if (typeof p === "string") return send(res, 400, { ok: false, error: "datos", message: p });
        return send(res, 200, await journal(t, p));
      }
      // Cómo están los asientos en el ERP (1.12, solo lectura): tipo, fecha, estado, usuario, líneas, mayorizados.
      if (req.method === "POST" && url.pathname === "/v1/asientos-estado") {
        const b = await readBody(req);
        const [err, t] = target(b, permitir);
        if (err) return send(res, ...err);
        const p = consultaParams(b);
        if (typeof p === "string") return send(res, 400, { ok: false, error: "datos", message: p });
        return send(res, 200, await journalInfo(t, p));
      }
      // Anular un asiento que grabó la app (1.13): copia a saeasto_an/saedasi_an, estado AN, inventario a pendiente.
      if (req.method === "POST" && url.pathname === "/v1/anular-asiento") {
        const b = await readBody(req);
        const [err, t] = target(b, permitir);
        if (err) return send(res, ...err);
        const p = anularAsientoParams(b);
        if (typeof p === "string") return send(res, 400, { ok: false, error: "datos", message: p });
        return send(res, 200, await journalVoid(t, p));
      }
      return send(res, 404, { ok: false, error: "ruta", message: "Ruta desconocida" });
    } catch (e) {
      return send(res, e?.status ?? 500, { ok: false, error: "agente", message: String(e?.message ?? e) });
    }
  });
}

// Arranque (solo si se ejecuta directamente, no al importarlo en pruebas).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (CLAVE.length < 32) {
    console.error("Falta CLAVE_AGENTE (32 caracteres o más). Puedes usar esta, generada ahora:");
    console.error("CLAVE_AGENTE=" + randomBytes(32).toString("base64url"));
    process.exit(1);
  }
  if (PERMITIR.size === 0) {
    console.error("Falta PERMITIR: lista de servidores host:puerto a los que el agente puede conectar (p. ej. 10.100.46.32:54320).");
    process.exit(1);
  }
  createAgent().listen(PUERTO, ESCUCHAR, () => {
    console.log(`Agente Acuimachala ${VERSION} escuchando en http://${ESCUCHAR}:${PUERTO}`);
    console.log(`Servidores permitidos: ${[...PERMITIR].join(", ")}`);
  });
}
