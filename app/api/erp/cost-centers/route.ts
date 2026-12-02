import { badRequest, erpCall, readJson } from "@/lib/erp-api";

export const dynamic = "force-dynamic";

/** GET /api/erp/cost-centers — árbol de centros de costos (path, tipo, código del ERP). */
export async function GET(req: Request) {
  return erpCall(req, (rpc, key_hash) => rpc("erp_cost_centers", { key_hash }));
}

/** PUT /api/erp/cost-centers — asigna el código del ERP a cada centro: [{ "path", "erp_code" }]. */
export async function PUT(req: Request) {
  const body = await readJson(req);
  if (!Array.isArray(body) || body.some((c) => typeof c?.path !== "string")) return badRequest("Envía una lista con path y erp_code");
  return erpCall(req, (rpc, key_hash) => rpc("erp_set_cost_center_codes", { key_hash, centers: body }));
}
