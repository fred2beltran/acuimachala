// Prueba de conexión a través del agente de la red interna (carpeta agente/), publicado por
// un túnel de Cloudflare. Corre solo en el servidor de la app.
import { describePgError } from "./conexiones";
import type { PgTarget, PgTestResult } from "./conexiones-pg";

export type AgentTarget = { url: string; key: string; cfClientId?: string; cfSecret?: string };

/** Traduce la respuesta del agente (o de Cloudflare) a un mensaje para la pantalla. */
export function describeAgentResponse(status: number, body: any, host: string): PgTestResult {
  if (status === 200 && body?.ok) return { ok: true, message: `Conexión correcta por el agente · PostgreSQL ${body.version ?? ""}`.trim() };
  if (status === 200 && body && body.ok === false) return { ok: false, message: describePgError({ code: body.code, message: body.message }, host, { viaAgent: true }) };
  if (status === 401 && body?.error === "clave") return { ok: false, message: "Clave del agente incorrecta" };
  if (status === 403 && body?.error === "no-permitido") return { ok: false, message: body.message };
  if (status === 401 || status === 403) return { ok: false, message: "Cloudflare Access bloqueó el pedido: revisa el Client ID y el Client Secret del service token" };
  if ([502, 503, 504, 521, 522, 523, 524, 530, 1033].includes(status)) return { ok: false, message: "El túnel no responde: revisa que cloudflared y el servicio del agente estén corriendo" };
  if (status === 404) return { ok: false, message: "Esa URL no es un agente de Acuimachala (o la versión del agente es antigua)" };
  return { ok: false, message: `El agente respondió ${status}${body?.message ? `: ${String(body.message).slice(0, 200)}` : ""}` };
}

export async function testViaAgent(agent: AgentTarget, t: PgTarget, fetchImpl: typeof fetch = fetch): Promise<PgTestResult> {
  const headers: Record<string, string> = { "content-type": "application/json", authorization: `Bearer ${agent.key}` };
  if (agent.cfClientId && agent.cfSecret) {
    headers["CF-Access-Client-Id"] = agent.cfClientId;
    headers["CF-Access-Client-Secret"] = agent.cfSecret;
  }
  let res: Response;
  try {
    res = await fetchImpl(`${agent.url.replace(/\/+$/, "")}/v1/probar`, {
      method: "POST",
      headers,
      body: JSON.stringify({ host: t.host, port: t.port, database: t.database_name, user: t.username, password: t.password, ssl_mode: t.ssl_mode }),
      signal: AbortSignal.timeout(15000),
      redirect: "manual",
      cache: "no-store",
    });
  } catch (e) {
    const name = (e as Error)?.name;
    return { ok: false, message: name === "TimeoutError" ? "El agente no respondió a tiempo" : "No se pudo llegar a la URL del agente: revisa la dirección y el túnel" };
  }
  // Cloudflare Access sin token redirige a su pantalla de inicio de sesión.
  if (res.status >= 300 && res.status < 400) return { ok: false, message: "Cloudflare Access pidió iniciar sesión: falta el service token (Client ID y Client Secret)" };
  const body = await res.json().catch(() => null);
  return describeAgentResponse(res.status, body, t.host);
}
