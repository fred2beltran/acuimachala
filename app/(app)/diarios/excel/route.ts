import { requireCompany } from "@/lib/data";
import { monthRange, SOURCES, type Source } from "@/lib/diarios";
import { toXlsx, xlsxResponse } from "@/lib/xlsx";

type Row = {
  line_no: number; account_code: string | null; account_name: string | null; cost_center_code: string | null; debit: number; credit: number; description: string | null;
  accounting_entries: { date: string; doc: string | null; source: Source; description: string | null; status: string; exported_at: string | null };
};

/** Líneas de los diarios (del mes o de uno solo) en el formato del asiento modelo, para cargarlas en el ERP. */
export async function GET(req: Request) {
  const { supabase: db, membership } = await requireCompany();
  if (membership.role !== "admin") return new Response("Solo la administración", { status: 403 });
  const sp = new URL(req.url).searchParams;
  const id = sp.get("id");
  const r = monthRange(sp.get("periodo") ?? "");
  let q = db.from("accounting_entry_lines")
    .select("line_no, account_code, account_name, cost_center_code, debit, credit, description, accounting_entries!inner(date, doc, source, description, status, exported_at)")
    .eq("company_id", membership.company_id).range(0, 49999);
  if (id) q = q.eq("entry_id", id);
  else {
    q = q.gte("accounting_entries.date", r.from).lte("accounting_entries.date", r.to).neq("accounting_entries.status", "anulado");
    const mov = sp.get("mov");
    if (mov && mov in SOURCES) q = q.eq("accounting_entries.source", mov);
    const st = sp.get("estado");
    if (st === "exportado") q = q.not("accounting_entries.exported_at", "is", null);
    else if (st) q = q.eq("accounting_entries.status", st).is("accounting_entries.exported_at", null);
  }
  const { data, error } = await q;
  if (error) return new Response(error.message, { status: 500 });
  const rows = ((data ?? []) as unknown as Row[])
    .sort((a, b) => a.accounting_entries.date.localeCompare(b.accounting_entries.date)
      || (a.accounting_entries.doc ?? "").localeCompare(b.accounting_entries.doc ?? "") || a.line_no - b.line_no)
    .map((l) => ({
      fecha: l.accounting_entries.date, documento: l.accounting_entries.doc, movimiento: SOURCES[l.accounting_entries.source] ?? l.accounting_entries.source,
      cod_cuenta: l.account_code, cuenta: l.account_name, centro: l.cost_center_code, debito: Number(l.debit), credito: Number(l.credit),
      criterio: l.description ?? l.accounting_entries.description,
    }));
  const buf = await toXlsx([{
    name: "Diarios",
    columns: [
      { header: "fecha", key: "fecha", width: 12, date: true, numFmt: "dd/mm/yyyy" },
      { header: "documento", key: "documento", width: 16 },
      { header: "movimiento", key: "movimiento", width: 18 },
      { header: "cod_cuenta", key: "cod_cuenta", width: 16 },
      { header: "cuenta", key: "cuenta", width: 36 },
      { header: "centro de costo ERP", key: "centro", width: 20 },
      { header: "debito", key: "debito", width: 14, numFmt: "#,##0.00" },
      { header: "credito", key: "credito", width: 14, numFmt: "#,##0.00" },
      { header: "criterio", key: "criterio", width: 44 },
    ],
    rows,
  }], "Diarios contables");
  return xlsxResponse(buf, id ? "diario" : `diarios-${r.month}`);
}
