import { computeCycleKpis } from "@/lib/kpis";
import { loadCycleData, requireCompany, today } from "@/lib/data";
import { resolveReportScope } from "@/lib/doc-ref";
import { cycleSheets, fileName } from "@/lib/export";
import { toXlsx, xlsxResponse } from "@/lib/xlsx";

export const maxDuration = 60;

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { supabase, memberships, connectionId, connectionCode, allConnections } = await requireCompany();
  const ambito = new URL(req.url).searchParams.get("ambito");
  const allCodes = allConnections.map((c) => c.code ?? c.name);
  const scopeInfo = resolveReportScope(ambito, connectionId, connectionCode, allConnections.length, allCodes);
  const loaded = await loadCycleData(supabase, id, { allWater: true, connectionId: scopeInfo.filterConnId });
  if (!loaded) return new Response("Ciclo no encontrado", { status: 404 });
  const { raw, data } = loaded;
  const company = memberships.find((m) => m.company_id === raw.cycle.company_id)?.companies.name ?? "";
  const k = computeCycleKpis(data, today());
  const name = fileName("Acuimachala", raw.cycle.ponds.name, scopeInfo.fileTag, raw.cycle.stocking_date);
  return xlsxResponse(await toXlsx(cycleSheets(`${company} (${scopeInfo.label})`, raw, k), name), name);
}
