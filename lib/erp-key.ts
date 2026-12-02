// Claves de servicio para la API del ERP. La clave completa se muestra una sola vez;
// en la base solo queda su hash SHA-256 y un prefijo para reconocerla.
import { createHash, randomBytes } from "node:crypto";

export const KEY_PREFIX = "acm_";
/** Cookie breve con la clave recién creada, para mostrarla una sola vez. */
export const ERP_KEY_COOKIE = "erp_clave_nueva";

export function generateErpKey(): { key: string; prefix: string; hash: string } {
  const key = KEY_PREFIX + randomBytes(32).toString("base64url");
  return { key, prefix: key.slice(0, 10), hash: hashErpKey(key) };
}

export const hashErpKey = (key: string) => createHash("sha256").update(key.trim(), "utf8").digest("hex");

/** Clave de la cabecera "Authorization: Bearer acm_…" (o "X-Api-Key"). */
export function keyFromRequest(req: Request): string | null {
  const auth = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(\S+)$/i.exec(auth.trim());
  const key = m?.[1] ?? req.headers.get("x-api-key")?.trim() ?? "";
  return key.startsWith(KEY_PREFIX) && key.length >= 40 ? key : null;
}
