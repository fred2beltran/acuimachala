import { requireCompany } from "@/lib/data";
import { isSource, journalsBySource, monthDoc, monthRange, sourceDoc, SOURCES, type MonthLine, type Source } from "@/lib/diarios";
import { toXlsx, xlsxResponse } from "@/lib/xlsx";

type Row = MonthLine & {
  line_no: number; description: string | null;
  accounting_entries: { date: string; doc: string | null; source: Source; description: string | null };
};

export const maxDuration = 60;

/**
 * Diarios previos del mes para el ERP, uno por tipo de movimiento, en el formato del asiento modelo y con fecha del
 * último día del mes. Con `tipo` (descargo, siembra, prorrateo…): hoja "Diario" de ese tipo y su "Detalle".
 * Sin `tipo`: una hoja por tipo y el "Detalle" de todos.
 */
export async function GET(req: Request) {
  const { supabase: db, membership, connectionId, connectionCode } = await requireCompany();
  if (membership.role !== "admin") return new Response("Solo la administración", { status: 403 });
  const params = new URL(req.url).searchParams;
  const r = monthRange(params.get("periodo") ?? "");
  const tipo = params.get("tipo");
  let q = db.from("accounting_entry_lines")
    .select("line_no, account_code, account_name, cost_center_code, debit, credit, description, accounting_entries!inner(date, doc, source, description, status)")
    .eq("company_id", membership.company_id).gte("accounting_entries.date", r.from).lte("accounting_entries.date", r.to)
    .neq("accounting_entries.status", "anulado");
  if (connectionId) q = q.eq("connection_id", connectionId);
  if (isSource(tipo)) q = q.eq("accounting_entries.source", tipo);
  const { data, error } = await q.range(0, 49999);
  if (error) return new Response(error.message, { status: 500 });
  const lines = (data ?? []) as unknown as Row[];
  const criterio = "Siembra y consumo directo de materia prima: las larvas y el balanceado se asignan a cada piscina desde el primer día (materia prima directa).";

  const diarios = journalsBySource(lines.map((l) => ({ ...l, source: l.accounting_entries.source }))).map((d) => ({
    source: d.source,
    rows: d.lines.map((l) => ({
      fecha: r.to, documento: sourceDoc(r.month, d.source), cod_cuenta: l.account_code, cuenta: l.account_name, centro: l.cost_center_code,
      debito: l.debit, credito: l.credit, criterio: d.source === "siembra" || d.source === "descargo" ? criterio : SOURCES[d.source],
    })),
  }));
  const detalle = [...lines]
    .sort((a, b) => a.accounting_entries.date.localeCompare(b.accounting_entries.date)
      || (a.accounting_entries.doc ?? "").localeCompare(b.accounting_entries.doc ?? "") || a.line_no - b.line_no)
    .map((l) => ({
      fecha: l.accounting_entries.date, documento: l.accounting_entries.doc, movimiento: SOURCES[l.accounting_entries.source] ?? l.accounting_entries.source,
      cod_cuenta: l.account_code, cuenta: l.account_name, centro: l.cost_center_code, debito: Number(l.debit), credito: Number(l.credit),
      criterio: l.description ?? l.accounting_entries.description,
    }));
  const cols = (extra: boolean) => [
    { header: "fecha", key: "fecha", width: 12, date: true, numFmt: "dd/mm/yyyy" },
    { header: "documento", key: "documento", width: 16 },
    ...(extra ? [{ header: "movimiento", key: "movimiento", width: 18 }] : []),
    { header: "cod_cuenta", key: "cod_cuenta", width: 16 },
    { header: "cuenta", key: "cuenta", width: 36 },
    { header: "centro de costo ERP", key: "centro", width: 20 },
    { header: "debito", key: "debito", width: 14, numFmt: "#,##0.00" },
    { header: "credito", key: "credito", width: 14, numFmt: "#,##0.00" },
    { header: "criterio", key: "criterio", width: 50 },
  ];
  const one = isSource(tipo);
  const sheets = one
    ? [{ name: "Diario", columns: cols(false), rows: diarios[0]?.rows ?? [] }]
    : diarios.map((d) => ({ name: SOURCES[d.source].slice(0, 31), columns: cols(false), rows: d.rows }));
  const code = (connectionCode ?? "erp").toLowerCase().replace(/[^a-z0-9_-]/g, "");
  const title = `${one ? sourceDoc(r.month, tipo) : monthDoc(r.month)}${connectionCode ? ` · ${connectionCode}` : ""}`;
  const buf = await toXlsx([...sheets, { name: "Detalle", columns: cols(true), rows: detalle }], title);
  return xlsxResponse(buf, one ? `diario-${code}-${tipo}-${r.month}` : `diarios-${code}-${r.month}`);
}
