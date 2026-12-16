import { computeCycleKpis } from "@/lib/kpis";
import { loadCyclesData, requireCompany, today } from "@/lib/data";
import { resolveReportScope } from "@/lib/doc-ref";
import { fileName, summarySheet } from "@/lib/export";
import { toXlsx, xlsxResponse } from "@/lib/xlsx";

export const maxDuration = 60;

/** Excel con todos los ciclos (abiertos y cerrados) en la conexión activa o en modo consolidado (?ambito=todos). */
export async function GET(req: Request) {
  const { supabase, membership, connectionId, connectionCode, allConnections } = await requireCompany();
  const ambito = new URL(req.url).searchParams.get("ambito");
  const allCodes = allConnections.map((c) => c.code ?? c.name);
  const scopeInfo = resolveReportScope(ambito, connectionId, connectionCode, allConnections.length, allCodes);

  const { data: cycles } = await supabase
    .from("cycles")
    .select("id")
    .eq("company_id", membership.company_id)
    .not("stocking_date", "is", null)
    .order("stocking_date", { ascending: false });
  const loaded = await loadCyclesData(supabase, (cycles ?? []).map((c) => c.id), { water: "none", connectionId: scopeInfo.filterConnId });
  const rows = (cycles ?? []).flatMap((c) => {
    const l = loaded.get(c.id);
    if (!l) return [];
    const cy = l.raw.cycle;
    return [{ pond: cy.ponds.name, stocking_date: cy.stocking_date, closed_at: cy.closed_at, hectares: l.data.hectares, k: computeCycleKpis(l.data, today()) }];
  });
  const name = fileName("Acuimachala", membership.companies.name, `ciclos-${scopeInfo.fileTag}`, today());
  return xlsxResponse(await toXlsx([summarySheet(rows)], name), name);
}
