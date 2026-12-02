import { badRequest, erpCall, readJson } from "@/lib/erp-api";

/** PUT /api/erp/accounts — sincroniza el plan de cuentas: [{ "code", "name", "postable" }]. */
export async function PUT(req: Request) {
  const body = await readJson(req);
  if (!Array.isArray(body) || body.some((a) => typeof a?.code !== "string")) return badRequest("Envía una lista de cuentas con code, name y postable");
  return erpCall(req, (rpc, key_hash) => rpc("erp_sync_accounts", { key_hash, accounts: body }));
}
