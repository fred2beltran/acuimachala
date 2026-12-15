import { computeCycleKpis } from "@/lib/kpis";
import { loadCyclesData, requireCompany, today } from "@/lib/data";
import { fileName, summarySheet } from "@/lib/export";
import { toXlsx, xlsxResponse } from "@/lib/xlsx";

export const maxDuration = 60;

/** Excel con todos los ciclos (abiertos y cerrados) de la empresa activa. */
export async function GET() {
  const { supabase, membership } = await requireCompany();
  const { data: cycles } = await supabase
    .from("cycles")
    .select("id")
    .eq("company_id", membership.company_id)
    .not("stocking_date", "is", null)
    .order("stocking_date", { ascending: false });
  // Todos los ciclos en pocas consultas por lotes (antes eran 7 consultas por ciclo).
  const loaded = await loadCyclesData(supabase, (cycles ?? []).map((c) => c.id), { water: "none" });
  const rows = (cycles ?? []).flatMap((c) => {
    const l = loaded.get(c.id);
    if (!l) return [];
    const cy = l.raw.cycle;
    return [{ pond: cy.ponds.name, stocking_date: cy.stocking_date, closed_at: cy.closed_at, hectares: l.data.hectares, k: computeCycleKpis(l.data, today()) }];
  });
  const name = fileName("Acuimachala", membership.companies.name, "ciclos", today());
  return xlsxResponse(await toXlsx([summarySheet(rows)], name), name);
}
