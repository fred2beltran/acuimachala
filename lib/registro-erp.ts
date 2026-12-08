// Crear cuenta con la cédula: valida la cédula ecuatoriana y busca a la persona en el ERP
// (tabla usuario) con la conexión de la empresa que recibe los registros. Solo en el servidor.
import { createHash, createHmac } from "node:crypto";
import { Client } from "pg";
import { describePgError, type SslMode } from "./conexiones";
import { describeAgentResponse } from "./conexiones-agente";
import { decryptSecret } from "./conexiones-cifrado";

/** Igual a USUARIO_SQL de agente/agente.mjs (una prueba lo revisa). La cédula viaja como parámetro. */
export const USUARIO_SQL = `
SELECT usuario_user, usuario_nombre, usuario_apellido
FROM comercial.usuario
WHERE empl_cod_empl = $1`;

export const NO_ENCONTRADO = "Usuario no encontrado. Regístralo en el ERP Jireh y vuelve a intentar.";

/**
 * Cédula ecuatoriana: 10 dígitos, provincia 01–24 (o 30, ecuatorianos en el exterior),
 * tercer dígito menor que 6 y dígito verificador por módulo 10. Devuelve el error o null.
 */
export function cedulaError(raw: string): string | null {
  const c = raw.trim();
  if (!/^\d{10}$/.test(c)) return "La cédula tiene 10 dígitos, sin guiones ni espacios";
  const prov = Number(c.slice(0, 2));
  if (!((prov >= 1 && prov <= 24) || prov === 30)) return "La cédula no es válida: los dos primeros dígitos son la provincia (01 a 24)";
  if (Number(c[2]) >= 6) return "La cédula no es válida: revisa el tercer dígito";
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    let d = Number(c[i]) * (i % 2 === 0 ? 2 : 1);
    if (d > 9) d -= 9;
    sum += d;
  }
  const check = (10 - (sum % 10)) % 10;
  if (check !== Number(c[9])) return "La cédula no es válida: revisa los números";
  return null;
}

/**
 * Llave con la que el servidor de la app lee la conexión de registro sin sesión. Se deriva de
 * CONEXIONES_CLAVE: la base solo guarda su huella (sha256), así que nadie más puede pedir la conexión.
 */
export function signupToken(secret = process.env.CONEXIONES_CLAVE): string {
  const s = (secret ?? "").trim();
  if (s.length < 32) throw new Error("Falta la variable CONEXIONES_CLAVE (32 caracteres o más) en el servidor");
  return createHmac("sha256", s).update("acuimachala-registro-erp").digest("hex");
}
export const tokenHash = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

export type ErpUser = { usuario: string | null; nombres: string; apellidos: string };
export type ErpUserResult = { ok: true; user: ErpUser | null } | { ok: false; message: string };

export type SignupConn = {
  company_id: string; mode: string | null; host: string | null; port: number | null; database_name: string | null; username: string | null;
  password_enc: string | null; ssl_mode: SslMode | null; agent_url: string | null; agent_key_enc: string | null;
  cf_access_client_id: string | null; cf_access_secret_enc: string | null;
};

const txt = (v: unknown) => (v == null ? "" : String(v).trim());
/** Primera fila del ERP (o null si la consulta salió vacía). */
export function toErpUser(rows: Record<string, unknown>[]): ErpUser | null {
  const r = rows[0];
  if (!r) return null;
  return { usuario: txt(r.usuario_user) || null, nombres: txt(r.usuario_nombre), apellidos: txt(r.usuario_apellido) };
}

const sslOption = (mode: SslMode | null) => (!mode || mode === "disable" ? false : mode === "require" ? { rejectUnauthorized: true } : { rejectUnauthorized: false });
const OLD_AGENT = "El agente del ERP es de una versión anterior: actualízalo a la 1.4.1 (agente/actualizar.ps1)";

/** Busca la cédula en la tabla usuario del ERP, por el agente o directo. */
export async function findErpUser(conn: SignupConn, cedula: string, fetchImpl: typeof fetch = fetch): Promise<ErpUserResult> {
  if (!/^\d{10}$/.test(cedula)) return { ok: false, message: "La cédula tiene 10 dígitos" };
  if (!conn.host || !conn.password_enc) return { ok: false, message: "La conexión del ERP para registros está incompleta: avisa al administrador" };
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
      res = await fetchImpl(`${conn.agent_url.replace(/\/+$/, "")}/v1/usuario`, {
        method: "POST", headers, redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(15000),
        body: JSON.stringify({ host: conn.host, port: conn.port, database: conn.database_name, user: conn.username, password, ssl_mode: conn.ssl_mode, cedula }),
      });
    } catch (e) {
      return { ok: false, message: (e as Error)?.name === "TimeoutError" ? "El ERP no respondió a tiempo. Intenta de nuevo en un momento." : "No se pudo llegar al ERP. Intenta de nuevo en un momento." };
    }
    if (res.status >= 300 && res.status < 400) return { ok: false, message: "Cloudflare Access pidió iniciar sesión: falta el service token" };
    const body = await res.json().catch(() => null);
    if (res.status === 200 && body?.ok && Array.isArray(body.items)) return { ok: true, user: toErpUser(body.items) };
    if (res.status === 404 && body?.error === "ruta") return { ok: false, message: OLD_AGENT };
    if (res.status === 200 && body?.ok === false && body.code === "42P01") return { ok: false, message: "No se encontró la tabla comercial.usuario en el ERP. Si el agente es anterior a la 1.4.1, actualízalo (agente/actualizar.ps1)" };
    return { ok: false, message: describeAgentResponse(res.status, body, conn.host).message };
  }

  const client = new Client({
    host: conn.host, port: conn.port ?? 5432, database: conn.database_name ?? undefined, user: conn.username ?? undefined, password,
    ssl: sslOption(conn.ssl_mode), connectionTimeoutMillis: 8000, query_timeout: 10000, statement_timeout: 10000, application_name: "acuimachala",
  });
  client.on("error", () => {});
  try {
    await client.connect();
    await client.query("BEGIN READ ONLY");
    const r = await client.query(USUARIO_SQL, [cedula]);
    await client.query("COMMIT");
    return { ok: true, user: toErpUser(r.rows) };
  } catch (e) {
    const code = (e as { code?: string })?.code;
    if (code === "42P01") return { ok: false, message: "No se encontró la tabla comercial.usuario en el ERP" };
    return { ok: false, message: describePgError(e, conn.host) };
  } finally {
    await client.end().catch(() => {});
  }
}
