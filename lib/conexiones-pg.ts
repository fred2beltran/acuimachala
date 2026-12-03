// Prueba de conexión a PostgreSQL. Corre solo en el servidor (acciones de Ajustes).
import { Client } from "pg";
import { describePgError, type SslMode } from "./conexiones";

export type PgTarget = { host: string; port: number; database_name: string; username: string; password: string; ssl_mode: SslMode };
export type PgTestResult = { ok: boolean; message: string };

const sslOption = (mode: SslMode) => (mode === "disable" ? false : mode === "require" ? { rejectUnauthorized: true } : { rejectUnauthorized: false });

/** Abre una conexión, lee la versión del servidor y la cierra. Nunca devuelve la contraseña. */
export async function testPgConnection(t: PgTarget): Promise<PgTestResult> {
  const client = new Client({
    host: t.host,
    port: t.port,
    database: t.database_name,
    user: t.username,
    password: t.password,
    ssl: sslOption(t.ssl_mode),
    connectionTimeoutMillis: 8000,
    query_timeout: 8000,
    statement_timeout: 8000,
    application_name: "acuimachala",
  });
  client.on("error", () => {});
  try {
    await client.connect();
    const r = await client.query<{ v: string }>("select current_setting('server_version') as v");
    return { ok: true, message: `Conexión correcta · PostgreSQL ${r.rows[0]?.v ?? ""}`.trim() };
  } catch (e) {
    return { ok: false, message: describePgError(e, t.host) };
  } finally {
    await client.end().catch(() => {});
  }
}
