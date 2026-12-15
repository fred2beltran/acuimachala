import { computeCycleKpis } from "@/lib/kpis";
import { loadCycleData, requireCompany, today } from "@/lib/data";
import { cycleSheets, fileName } from "@/lib/export";
import { toXlsx, xlsxResponse } from "@/lib/xlsx";

export const maxDuration = 60;

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { supabase, memberships } = await requireCompany();
  const loaded = await loadCycleData(supabase, id, { allWater: true });
  if (!loaded) return new Response("Ciclo no encontrado", { status: 404 });
  const { raw, data } = loaded;
  const company = memberships.find((m) => m.company_id === raw.cycle.company_id)?.companies.name ?? "";
  const k = computeCycleKpis(data, today());
  const name = fileName("Acuimachala", raw.cycle.ponds.name, raw.cycle.stocking_date);
  return xlsxResponse(await toXlsx(cycleSheets(company, raw, k), name), name);
}
