// Conexiones a bases PostgreSQL externas (ERP): opciones, validación del formulario
// y errores en español. Sin dependencias de Node, para usarlo también en el formulario.

export type SslMode = "disable" | "require" | "no-verify";
export const SSL_MODES: { value: SslMode; label: string }[] = [
  { value: "disable", label: "Sin SSL" },
  { value: "require", label: "SSL con certificado verificado" },
  { value: "no-verify", label: "SSL sin verificar el certificado" },
];

export type ConnMode = "directa" | "agente";
export const CONN_MODES: { value: ConnMode; label: string }[] = [
  { value: "directa", label: "Directa" },
  { value: "agente", label: "Por agente (túnel)" },
];

export type ConnectionInput = {
  mode: ConnMode;
  name: string;
  /** Prefijo corto único en la empresa (ej. AZ, PL) para secuenciales y badges. */
  code: string;
  host: string;
  port: number;
  database_name: string;
  username: string;
  /** Vacía al editar: se mantiene la guardada. */
  password: string;
  ssl_mode: SslMode;
  /** Solo en modo agente. */
  agent_url: string;
  /** Vacía al editar: se mantiene la guardada. */
  agent_key: string;
  cf_access_client_id: string;
  /** Vacío al editar: se mantiene el guardado. */
  cf_access_secret: string;
};

// Validación --------------------------------------------------------------------------------
const HOST_RE = /^(?=.{1,255}$)[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$|^[0-9A-Fa-f]*:[0-9A-Fa-f]*:[0-9A-Fa-f:.]*$/;

export function parseConnectionForm(f: FormData): { value: ConnectionInput; errors: string[] } {
  const s = (k: string) => String(f.get(k) ?? "").trim();
  const errors: string[] = [];
  const portText = s("port") || "5432";
  const port = Number(portText);
  const ssl = s("ssl_mode") as SslMode;
  const mode: ConnMode = s("mode") === "agente" ? "agente" : "directa";
  const rawCode = s("code").toUpperCase();
  const value: ConnectionInput = {
    mode,
    name: s("name"),
    code: rawCode,
    host: s("host").replace(/^\[|\]$/g, ""),
    port,
    database_name: s("database_name"),
    username: s("username"),
    password: String(f.get("password") ?? ""),
    ssl_mode: SSL_MODES.some((m) => m.value === ssl) ? ssl : "disable",
    agent_url: mode === "agente" ? s("agent_url").replace(/\/+$/, "") : "",
    agent_key: mode === "agente" ? s("agent_key") : "",
    cf_access_client_id: mode === "agente" ? s("cf_access_client_id") : "",
    cf_access_secret: mode === "agente" ? s("cf_access_secret") : "",
  };
  if (!value.name) errors.push("Escribe un nombre para la conexión");
  if (value.code && !/^[A-Z0-9]{2,6}$/.test(value.code)) errors.push("El prefijo debe tener de 2 a 6 letras o números (por ejemplo AZ o PL)");
  if (!value.host) errors.push("Escribe el servidor (IP o nombre)");
  else if (!HOST_RE.test(value.host)) errors.push("El servidor solo lleva la IP o el nombre, sin http:// ni puerto");
  if (!/^\d+$/.test(portText) || port < 1 || port > 65535) errors.push("El puerto va de 1 a 65535 (PostgreSQL usa 5432)");
  if (!value.database_name) errors.push("Escribe el nombre de la base de datos");
  if (!value.username) errors.push("Escribe el usuario");
  if (value.password.length > 512) errors.push("La contraseña es demasiado larga");
  if (mode === "agente") {
    const err = agentUrlError(value.agent_url);
    if (err) errors.push(err);
    if (value.agent_key && value.agent_key.length < 32) errors.push("La clave del agente tiene 32 caracteres o más");
    if (value.cf_access_secret && !value.cf_access_client_id) errors.push("Falta el Client ID de Cloudflare Access");
  }
  return { value, errors };
}

/** HTTPS obligatorio; http solo para probar en este mismo equipo (localhost). */
export function agentUrlError(url: string): string | null {
  if (!url) return "Escribe la URL del agente (p. ej. https://agente.tudominio.com)";
  let u: URL;
  try { u = new URL(url); } catch { return "La URL del agente no es válida"; }
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return "La URL del agente debe empezar con https://";
  if (u.username || u.password || u.search || u.hash) return "La URL del agente solo lleva la dirección, sin usuario ni parámetros";
  return null;
}

/** IP de red privada o local: un servidor en internet (Vercel) no la alcanza. */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase();
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".lan") || h === "::1") return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(h);
  if (m) {
    const a = Number(m[1]), b = Number(m[2]);
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  return /^f[cd][0-9a-f]{2}:/.test(h) || h.startsWith("fe80:");
}

/** Mensaje claro en español para un error del controlador pg o de la red. */
export function describePgError(e: unknown, host: string, opts: { viaAgent?: boolean } = {}): string {
  const err = e as { code?: string; message?: string };
  const code = err?.code ?? "";
  const msg = String(err?.message ?? e ?? "");
  const privateHint = !opts.viaAgent && isPrivateHost(host)
    ? ` ${host} es una IP de red interna: la app publicada en internet no la alcanza. Funciona desde un equipo de tu red, o con una IP pública, VPN o túnel.`
    : "";
  if (code === "28P01" || code === "28000") return "Usuario o contraseña incorrectos";
  if (code === "3D000") return "La base de datos no existe en ese servidor";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return `No se encontró el servidor ${host}. Revisa el nombre`;
  if (code === "ECONNREFUSED") return `El servidor rechazó la conexión: revisa el puerto y que PostgreSQL acepte conexiones remotas (listen_addresses y pg_hba.conf).${privateHint}`;
  if (code === "ETIMEDOUT" || code === "EHOSTUNREACH" || code === "ENETUNREACH" || /timeout/i.test(msg))
    return `No hubo respuesta del servidor a tiempo.${privateHint || (opts.viaAgent ? " Revisa que el equipo del agente llegue a esa IP y puerto (cortafuegos)." : " Revisa la IP, el puerto y el cortafuegos.")}`;
  if (/no pg_hba\.conf entry/i.test(msg)) return "PostgreSQL no permite conexiones desde esta dirección: agrégala en pg_hba.conf";
  if (/does not support SSL|SSL off/i.test(msg)) return "El servidor no acepta SSL: elige «Sin SSL»";
  if (/self[- ]signed|certificate/i.test(msg)) return "El certificado SSL no se pudo verificar: elige «SSL sin verificar el certificado»";
  return `No se pudo conectar: ${msg.slice(0, 200)}`;
}

/** Resumen seguro (sin credenciales) de una conexión ERP para mostrar en la barra superior. */
export type ErpConnectionSummary = {
  id: string;
  name: string;
  code?: string | null;
  database_name: string;
  host: string;
  port: number;
  last_test_ok: boolean | null;
  is_default?: boolean;
  is_active: boolean;
};

export type ErpTone = "primary" | "alt" | "extra" | "none";

/**
 * Tono visual determinístico para distinguir de un vistazo cada ERP:
 * AZ = azul principal (#0366B4), PL = blanco roto (#F2F0EF). Si no tiene código AZ/PL,
 * usa el orden de creación para retrocompatibilidad.
 */
export function erpConnectionTone(
  connections: Pick<ErpConnectionSummary, "id" | "code" | "is_default">[],
  activeId: string | null,
): ErpTone {
  if (!activeId) return "none";
  const idx = connections.findIndex((c) => c.id === activeId);
  if (idx < 0) return "none";
  const code = connections[idx].code?.trim().toUpperCase();
  if (code === "AZ") return "primary";
  if (code === "PL") return "alt";
  if (idx === 0) return "primary";
  if (idx === 1) return "alt";
  return "extra";
}

/** Etiqueta compacta de destino ERP (base de datos y servidor). */
export function erpConnectionEndpoint(c: Pick<ErpConnectionSummary, "database_name" | "host" | "port">): string {
  return `${c.database_name} · ${c.host}:${c.port}`;
}
