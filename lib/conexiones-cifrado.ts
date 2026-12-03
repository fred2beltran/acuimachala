// Cifrado de las contraseñas de conexiones (AES-256-GCM). Solo en el servidor.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const VERSION = "v1";

/** Clave de 32 bytes derivada de CONEXIONES_CLAVE. Sin ella no se guarda ninguna contraseña. */
function keyFrom(secret: string | undefined): Buffer {
  const s = (secret ?? "").trim();
  if (s.length < 32) throw new Error("Falta la variable CONEXIONES_CLAVE (32 caracteres o más) en el servidor");
  return createHash("sha256").update(s, "utf8").digest();
}

export function encryptSecret(plain: string, secret = process.env.CONEXIONES_CLAVE): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFrom(secret), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(":");
}

export function decryptSecret(stored: string, secret = process.env.CONEXIONES_CLAVE): string {
  const [v, iv, tag, ct] = stored.split(":");
  if (v !== VERSION || !iv || !tag || ct === undefined) throw new Error("La contraseña guardada no tiene un formato válido");
  const decipher = createDecipheriv("aes-256-gcm", keyFrom(secret), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  try {
    return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    throw new Error("No se pudo descifrar la contraseña: ¿cambió CONEXIONES_CLAVE? Vuelve a escribirla y guarda");
  }
}
