// Base de la API para el ERP (app/api/erp/...). El ERP entra sin sesión de usuario,
// con una clave de servicio por empresa; las funciones SQL erp_* validan su hash.
import { createClient } from "@supabase/supabase-js";
import { hashErpKey, keyFromRequest } from "./erp-key";

type RpcResult = PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>;
type Rpc = (fn: string, args: Record<string, unknown>) => RpcResult;

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

const STATUS: Record<string, number> = { "28000": 401, P0002: 404, P0001: 409, "22P02": 400, "23514": 400 };

/** Valida la clave, llama a la función y devuelve JSON con un código HTTP coherente. */
export async function erpCall(req: Request, run: (rpc: Rpc, keyHash: string) => RpcResult) {
  const key = keyFromRequest(req);
  if (!key) return json({ error: "Falta la clave de servicio (Authorization: Bearer acm_…)" }, 401);
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await run((fn, args) => db.rpc(fn, args as never), hashErpKey(key));
  if (error) {
    const status = error.code === "23514" && /firewall erp/i.test(error.message) ? 403 : (STATUS[error.code ?? ""] ?? 400);
    return json({ error: error.message }, status);
  }
  return json(data);
}

/** Cuerpo JSON o null si no es válido. */
export async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return null;
  }
}

export const badRequest = (msg: string) => json({ error: msg }, 400);

export const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
