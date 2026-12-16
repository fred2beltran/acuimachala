import type { NextRequest } from "next/server";
import { requireCompany } from "@/lib/data";
import { MOVEMENTS, type Movement } from "@/lib/cuentas-contables";
import { toXlsx, xlsxResponse } from "@/lib/xlsx";

export const maxDuration = 60;

/**
 * Cuentas por producto en el mismo formato que se carga (sirve de plantilla si aún no hay ninguna):
 * se descarga por conexión ERP (?conn=<id>, por defecto la conexión activa), se edita en Excel y se vuelve a cargar.
 */
export async function GET(req: NextRequest) {
  const { supabase: db, membership, connectionId, allConnections } = await requireCompany();
  if (membership.role !== "admin") return new Response("Solo la administración", { status: 403 });
  const requested = req.nextUrl.searchParams.get("conn");
  const selected =
    (requested ? allConnections.find((c) => c.id === requested) : null)
    ?? allConnections.find((c) => c.id === connectionId)
    ?? allConnections[0]
    ?? null;
  const targetConnId = selected?.id ?? connectionId;
  const code = (selected?.code ?? selected?.name ?? "erp").toLowerCase().replace(/[^a-z0-9_-]/g, "");

  const cols = "product_code, product_name, movement, debit_account, debit_name, credit_account, credit_name";
  const read = (c: string) => {
    const q = db.from("product_accounts").select(c).eq("company_id", membership.company_id);
    return (targetConnId ? q.eq("connection_id", targetConnId) : q).order("product_code").order("movement").range(0, 9999);
  };
  let res = await read(`${cols}, prorratea`);
  if (res.error && ["42703", "PGRST204"].includes(res.error.code ?? "")) res = await read(cols);
  const { data, error } = res as unknown as { data: { movement: string; prorratea?: boolean }[] | null; error: { message: string } | null };
  if (error) return new Response(error.message, { status: 500 });
  const rows = (data ?? []).map((r) => ({ ...r, movement: r.movement === "todos" ? "" : MOVEMENTS[r.movement as Movement] ?? r.movement, prorratea: r.prorratea ? "si" : "no" }));
  const buf = await toXlsx([{
    name: "Cuentas",
    columns: [
      { header: "codigo producto", key: "product_code", width: 18 },
      { header: "cta_debito", key: "debit_account", width: 16 },
      { header: "nombre_deb", key: "debit_name", width: 36 },
      { header: "cta_credito", key: "credit_account", width: 16 },
      { header: "nombre_cre", key: "credit_name", width: 36 },
      { header: "movimiento", key: "movement", width: 20 },
      { header: "nombre producto", key: "product_name", width: 36 },
      { header: "prorratea", key: "prorratea", width: 11 },
    ],
    rows,
  }], `Cuentas contables por producto (${(selected?.code ?? selected?.name ?? "ERP").toUpperCase()})`);
  return xlsxResponse(buf, `cuentas-contables-${code}`);
}
