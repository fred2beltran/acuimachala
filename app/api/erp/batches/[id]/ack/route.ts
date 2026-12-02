import { badRequest, erpCall, isUuid, readJson } from "@/lib/erp-api";

/**
 * POST /api/erp/batches/{id}/ack — el ERP confirma el asiento.
 * Cuerpo: { "idempotency_key": "...", "erp_document_id": "AS-123" } o { "idempotency_key": "...", "error": "motivo" }.
 * Repetir la misma confirmación no cambia nada (idempotente).
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) return badRequest("id de lote no válido");
  const body = (await readJson(req)) as { idempotency_key?: unknown; erp_document_id?: unknown; error?: unknown } | null;
  if (!body || typeof body.idempotency_key !== "string") return badRequest("Falta idempotency_key");
  const doc = typeof body.erp_document_id === "string" ? body.erp_document_id : null;
  const err = typeof body.error === "string" ? body.error : null;
  if (!doc && !err) return badRequest("Envía erp_document_id o error");
  return erpCall(req, (rpc, key_hash) =>
    rpc("erp_ack_batch", { key_hash, p_batch_id: id, p_idempotency_key: body.idempotency_key, p_erp_document_id: doc, p_error: err }),
  );
}
