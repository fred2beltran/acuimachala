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

export const VERSION = "1.0.0";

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

function send(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(text);
}

async function readBody(req, limit = 16 * 1024) {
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

export function createAgent({ clave = CLAVE, permitir = PERMITIR, test = probar } = {}) {
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://agente");
    try {
      if (req.method === "GET" && url.pathname === "/salud") return send(res, 200, { ok: true, agente: "acuimachala", version: VERSION });
      if (!keyMatches(req.headers.authorization, clave)) return send(res, 401, { ok: false, error: "clave", message: "Clave del agente incorrecta" });
      if (req.method === "POST" && url.pathname === "/v1/probar") {
        const b = await readBody(req);
        const host = String(b.host ?? "").trim().toLowerCase();
        const port = Number(b.port);
        if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || !b.database || !b.user)
          return send(res, 400, { ok: false, error: "datos", message: "Faltan datos de la conexión" });
        if (!permitir.has(`${host}:${port}`))
          return send(res, 403, { ok: false, error: "no-permitido", message: `El agente no tiene permitido conectar a ${host}:${port}. Agrégalo en PERMITIR` });
        const r = await test({ host, port, database: String(b.database), user: String(b.user), password: String(b.password ?? ""), ssl_mode: String(b.ssl_mode ?? "disable") });
        return send(res, 200, r);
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
