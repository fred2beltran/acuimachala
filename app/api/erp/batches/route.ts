import { erpCall } from "@/lib/erp-api";

export const dynamic = "force-dynamic";
const STATUSES = new Set(["borrador", "aprobado", "enviado", "contabilizado", "error", "todos"]);

/** GET /api/erp/batches?status=aprobado — lotes de asientos con sus líneas. */
export async function GET(req: Request) {
  const s = new URL(req.url).searchParams.get("status") ?? "aprobado";
  if (!STATUSES.has(s)) return Response.json({ error: "status no válido" }, { status: 400 });
  return erpCall(req, (rpc, key_hash) => rpc("erp_list_batches", { key_hash, p_status: s === "todos" ? null : s }));
}
