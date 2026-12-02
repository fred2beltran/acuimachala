import { computeCycleKpis } from "@/lib/kpis";
import { loadCycleData, requireCompany, today } from "@/lib/data";
import { fileName, summarySheet } from "@/lib/export";
import { toXlsx, xlsxResponse } from "@/lib/xlsx";

/** Excel con todos los ciclos (abiertos y cerrados) de la empresa activa. */
export async function GET() {
  const { supabase, membership } = await requireCompany();
  const { data: cycles } = await supabase
    .from("cycles")
    .select("id")
    .eq("company_id", membership.company_id)
    .order("stocking_date", { ascending: false });
  const rows = (
    await Promise.all(
      (cycles ?? []).map(async (c) => {
        const loaded = await loadCycleData(supabase, c.id);
        if (!loaded) return null;
        const cy = loaded.raw.cycle;
        return { pond: cy.ponds.name, stocking_date: cy.stocking_date, closed_at: cy.closed_at, hectares: loaded.data.hectares, k: computeCycleKpis(loaded.data, today()) };
      }),
    )
  ).filter((r): r is NonNullable<typeof r> => r != null);
  const name = fileName("Acuimachala", membership.companies.name, "ciclos", today());
  return xlsxResponse(await toXlsx([summarySheet(rows)], name), name);
}
