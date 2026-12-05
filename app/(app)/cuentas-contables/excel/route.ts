import { requireCompany } from "@/lib/data";
import { MOVEMENTS, type Movement } from "@/lib/cuentas-contables";
import { toXlsx, xlsxResponse } from "@/lib/xlsx";

/**
 * Cuentas por producto en el mismo formato que se carga (sirve de plantilla si aún no hay ninguna):
 * se descarga, se edita en Excel y se vuelve a cargar.
 */
export async function GET() {
  const { supabase: db, membership } = await requireCompany();
  if (membership.role !== "admin") return new Response("Solo la administración", { status: 403 });
  const { data, error } = await db.from("product_accounts")
    .select("product_code, product_name, movement, debit_account, debit_name, credit_account, credit_name")
    .eq("company_id", membership.company_id).order("product_code").order("movement").range(0, 9999);
  if (error) return new Response(error.message, { status: 500 });
  const rows = (data ?? []).map((r) => ({ ...r, movement: r.movement === "todos" ? "" : MOVEMENTS[r.movement as Movement] ?? r.movement }));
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
    ],
    rows,
  }], "Cuentas contables por producto");
  return xlsxResponse(buf, "cuentas-contables");
}
