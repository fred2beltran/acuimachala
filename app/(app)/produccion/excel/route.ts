import { requireCompany } from "@/lib/data";
import { formatHarvestRef, resolveReportScope } from "@/lib/doc-ref";
import type { Column, Sheet } from "@/lib/export";
import { GRAMS_PER_LB } from "@/lib/kpis";
import type { ProdTotales } from "@/lib/produccion";
import { loadProduccion, type ProdSearch } from "@/lib/produccion-data";
import { toXlsx, xlsxResponse } from "@/lib/xlsx";

const N0 = "#,##0";
const N1 = "#,##0.0";
const N2 = "#,##0.00";
const N3 = "#,##0.000";
const r = (n: number | null | undefined, d = 2) => (n == null || !Number.isFinite(n) ? null : Number(n.toFixed(d)));

export const maxDuration = 60;

/** Producción en Excel con los mismos filtros de la pantalla: índices por camaronera, corridas y cosechas. */
export async function GET(req: Request) {
  const { supabase, membership, connectionId, connectionCode, allConnections } = await requireCompany();
  const isAdmin = membership.role === "admin";
  const sp = Object.fromEntries(new URL(req.url).searchParams) as ProdSearch;
  const allCodes = allConnections.map((c) => c.code ?? c.name);
  const scopeInfo = resolveReportScope(sp.ambito, connectionId, connectionCode, allConnections.length, allCodes);
  const connCodeById = new Map(allConnections.map((c) => [c.id, c.code ?? c.name]));
  const p = await loadProduccion(supabase, membership.company_id, sp, scopeInfo.filterConnId);

  const idxCols: Column[] = [
    { header: "Días de cultivo", key: "days", numFmt: N0 },
    { header: "Supervivencia %", key: "survival", numFmt: N1 },
    { header: "Peso promedio g", key: "weight", numFmt: N2 },
    { header: "Crecimiento g/semana", key: "growth", numFmt: N2 },
    { header: "FCR", key: "fcr", numFmt: N2 },
    { header: "Alimento kg", key: "feed", numFmt: N0 },
    { header: "Lb cosechadas", key: "lb", numFmt: N0 },
    { header: "Lb entero", key: "entero", numFmt: N0 },
    { header: "Lb cola", key: "cola", numFmt: N0 },
    { header: "Lb raleo", key: "raleo", numFmt: N0 },
    { header: "Lb final", key: "final", numFmt: N0 },
    { header: "Lb/ha", key: "lbHa", numFmt: N0 },
    { header: "Lb/ha/día", key: "lbHaDia", numFmt: N1 },
    ...(isAdmin ? [{ header: "Costo total USD", key: "cost", numFmt: N2 }, { header: "Costo por lb USD", key: "costLb", numFmt: N3 }] : []),
  ];
  const idx = (t: ProdTotales) => ({
    days: r(t.days, 0), survival: r(t.survivalPct, 1), weight: r(t.avgWeightG), growth: r(t.weeklyGrowthG), fcr: r(t.fcr), feed: r(t.feedKg, 0),
    lb: r(t.harvestedLb, 0), entero: r(t.lbEntero, 0), cola: r(t.lbCola, 0), raleo: r(t.lbRaleo, 0), final: r(t.lbFinal, 0),
    lbHa: r(t.lbHa, 0), lbHaDia: r(t.lbHaDia, 1), cost: r(t.totalCost), costLb: r(t.costPerLb, 3),
  });

  const camaroneras: Sheet = {
    name: "Cerradas por camaronera",
    columns: [{ header: "Camaronera", key: "farm", width: 24 }, { header: "Corridas cerradas", key: "n", numFmt: N0 }, { header: "Hectáreas", key: "ha", numFmt: N2 }, ...idxCols],
    rows: [
      ...p.grupos.filter((g) => g.cerradas.corridas > 0).map((g) => ({ farm: g.label, n: g.cerradas.corridas, ha: r(g.cerradas.hectares), ...idx(g.cerradas) })),
      ...(p.cerradas.corridas > 0 ? [{ farm: "TOTAL", n: p.cerradas.corridas, ha: r(p.cerradas.hectares), ...idx(p.cerradas) }] : []),
    ],
  };

  const corridas: Sheet = {
    name: "Corridas",
    columns: [
      { header: "Camaronera", key: "farm", width: 24 }, { header: "Piscina", key: "pond" }, { header: "Corrida", key: "label", width: 20 },
      { header: "Hectáreas", key: "ha", numFmt: N2 }, { header: "Siembra", key: "stocking", date: true, numFmt: "dd/mm/yyyy" },
      { header: "Cierre", key: "closed", date: true, numFmt: "dd/mm/yyyy" }, { header: "Larvas sembradas", key: "stocked", numFmt: N0 },
      { header: "Larvas/m²", key: "density", numFmt: N1 }, { header: "En pie lb", key: "standing", numFmt: N0 },
      ...idxCols,
    ],
    rows: p.grupos.flatMap((g) => g.corridas.map((c) => ({
      farm: g.label, pond: c.pond, label: c.label, ha: r(c.hectares), stocking: c.stockingDate, closed: c.closedAt ?? "", stocked: c.stocked,
      density: r(c.densityPerM2, 1), standing: c.closedAt ? null : r(c.biomassLb, 0),
      days: c.days, survival: r(c.survivalPct, 1), weight: r(c.avgWeightG), growth: r(c.weeklyGrowthG), fcr: r(c.fcr), feed: r(c.feedKg, 0),
      lb: r(c.harvestedLb, 0), entero: r(c.lbEntero, 0), cola: r(c.lbCola, 0), raleo: r(c.lbRaleo, 0), final: r(c.lbFinal, 0),
      lbHa: r(c.lbHa, 0), lbHaDia: r(c.lbHaDia, 1), cost: r(c.totalCost), costLb: r(c.costPerLb, 3),
    }))),
  };

  const cosechas: Sheet = {
    name: "Cosechas",
    columns: [
      { header: "Nº", key: "doc", width: 14 }, { header: "Conexión", key: "conn", width: 10 }, { header: "Fecha", key: "date", date: true, numFmt: "dd/mm/yyyy" },
      { header: "Camaronera", key: "farm", width: 24 }, { header: "Piscina", key: "pond" }, { header: "Tipo", key: "type" },
      { header: "Presentación", key: "pres" }, { header: "Libras", key: "lb", numFmt: N0 }, { header: "Peso g", key: "w", numFmt: N2 },
      { header: "Talla (piezas/lb)", key: "talla", numFmt: N0 },
      ...(isAdmin ? [{ header: "Costo USD", key: "cost", numFmt: N2 }, { header: "Costo por lb USD", key: "costLb", numFmt: N3 }] : []),
    ],
    rows: p.cosechas.map((h) => ({
      doc: h.doc ? formatHarvestRef(h.doc, h.docPrefix) : "",
      conn: (h.connectionId && connCodeById.get(h.connectionId)) ?? connectionCode ?? "",
      date: h.date, farm: p.farmLabel(h.farmId), pond: h.pond,
      type: h.harvest_type === "final" ? "Final" : "Raleo", pres: h.presentation === "cola" ? "Cola" : "Entero", lb: r(Number(h.pounds), 0),
      w: r(h.avg_weight_g ?? null), talla: h.avg_weight_g ? r(GRAMS_PER_LB / Number(h.avg_weight_g), 0) : null,
      cost: h.cost == null ? null : r(Number(h.cost)), costLb: h.cost == null ? null : r(Number(h.cost) / Number(h.pounds), 3),
    })),
  };

  const buf = await toXlsx([camaroneras, corridas, cosechas], `Producción (${scopeInfo.label}) ${p.desde} a ${p.hasta}`);
  return xlsxResponse(buf, `produccion-${scopeInfo.fileTag}-${p.desde}-${p.hasta}`);
}
