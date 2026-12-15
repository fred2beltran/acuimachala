import { requireCompany } from "@/lib/data";
import { journalCsv, periodEnd } from "@/lib/costos";
import { fetchAll } from "@/lib/costos-data";
import { fileName } from "@/lib/export";
import { toXlsx, xlsxResponse } from "@/lib/xlsx";

type Line = { line_no: number; date: string; account_code: string | null; cost_center_code: string; debit: number; credit: number; description: string };

export const maxDuration = 60;

/** Lote de asientos en CSV o Excel, con columnas fijas, para importarlo en cualquier ERP. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { supabase: db, membership } = await requireCompany();
  if (membership.role !== "admin") return new Response("Solo la administración", { status: 403 });
  const { data: batch } = await db.from("journal_batches").select("id, period, kind").eq("id", id).maybeSingle();
  if (!batch) return new Response("Lote no encontrado", { status: 404 });
  const lines = await fetchAll<Line>((a, b) =>
    db.from("journal_lines").select("line_no, date, account_code, cost_center_code, debit, credit, description").eq("batch_id", id).order("line_no").range(a, b),
  );
  const name = fileName("Acuimachala", "asientos", batch.kind, periodEnd(batch.period));
  if (new URL(req.url).searchParams.get("formato") === "xlsx") {
    const sheet = {
      name: "Asientos",
      columns: [
        { header: "Línea", key: "line_no", width: 7, numFmt: "0" },
        { header: "Fecha", key: "date", width: 12, date: true, numFmt: "dd/mm/yyyy" },
        { header: "Cuenta", key: "account_code", width: 16 },
        { header: "Centro de costo", key: "cost_center_code", width: 26 },
        { header: "Debe", key: "debit", width: 14, numFmt: "#,##0.00" },
        { header: "Haber", key: "credit", width: 14, numFmt: "#,##0.00" },
        { header: "Glosa", key: "description", width: 44 },
      ],
      rows: lines.map((l) => ({ ...l, debit: Number(l.debit), credit: Number(l.credit) })),
    };
    return xlsxResponse(await toXlsx([sheet], name), name);
  }
  return new Response(journalCsv(lines), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${name}.csv"`,
      "cache-control": "no-store",
    },
  });
}
