import { badRequest, erpCall, isUuid } from "@/lib/erp-api";

export const dynamic = "force-dynamic";

/** GET /api/erp/cycles/{id}/cost — costo acumulado, libras cosechadas y costo por libra de una corrida. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) return badRequest("id de ciclo no válido");
  return erpCall(req, (rpc, key_hash) => rpc("erp_cycle_cost", { key_hash, p_cycle_id: id }));
}
