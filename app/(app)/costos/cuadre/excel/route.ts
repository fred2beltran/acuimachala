import { requireCompany } from "@/lib/data";
import { resolveReportScope } from "@/lib/doc-ref";
import type { Sheet } from "@/lib/export";
import { estadoCuadre } from "@/lib/cuadre";
import { loadCuadre } from "@/lib/cuadre-data";
import type { ProdSearch } from "@/lib/produccion-data";
import { toXlsx, xlsxResponse } from "@/lib/xlsx";

const N0 = "#,##0";
const N2 = "#,##0.00";
const N3 = "#,##0.000";
const r = (n: number | null | undefined, d = 2) => (n == null || !Number.isFinite(n) ? null : Number(n.toFixed(d)));

export const maxDuration = 60;

/** Cuadre de producción en Excel, con los filtros de la pantalla: corridas, cosechas y diferencias. Solo administración. */
export async function GET(req: Request) {
  const { supabase, membership, connectionId, connectionCode, allConnections } = await requireCompany();
  if (membership.role !== "admin") return new Response("Solo administración", { status: 403 });
  const sp = Object.fromEntries(new URL(req.url).searchParams) as ProdSearch;
  const allCodes = allConnections.map((c) => c.code ?? c.name);
  const scopeInfo = resolveReportScope(sp.ambito, connectionId, connectionCode, allConnections.length, allCodes);
  const p = await loadCuadre(supabase, membership.company_id, sp, scopeInfo.filterConnId);
  if (p.missing) return new Response("Falta ejecutar la migración 0051_cuadre_produccion.sql", { status: 409 });

  const corridas: Sheet = {
    name: "Corridas",
    columns: [
      { header: "Camaronera", key: "farm", width: 24 }, { header: "Piscina", key: "pond" }, { header: "Corrida", key: "label", width: 20 },
      { header: "Cierre", key: "closed", date: true, numFmt: "dd/mm/yyyy" }, { header: "Lb cosechadas", key: "lb", numFmt: N0 },
      { header: "Larva y juveniles", key: "larva", numFmt: N2 }, { header: "Alimento", key: "alim", numFmt: N2 }, { header: "Insumos", key: "insum", numFmt: N2 },
      { header: "Indirectos", key: "ind", numFmt: N2 }, { header: "Otros", key: "otros", numFmt: N2 }, { header: "Costo cargado", key: "cargado", numFmt: N2 },
      { header: "A cosechas", key: "cos", numFmt: N2 }, { header: "Mortalidad anormal", key: "mort", numFmt: N2 }, { header: "Ajuste de cierre", key: "cie", numFmt: N2 },
      { header: "Saldo en piscina", key: "saldo", numFmt: N2 }, { header: "Descuadre", key: "desc", numFmt: N2 },
      { header: "Saldo según diarios", key: "diario", numFmt: N2 }, { header: "Costo en Producción", key: "oper", numFmt: N2 },
      { header: "Costo por lb", key: "costLb", numFmt: N3 }, { header: "Cuadre", key: "estado", width: 18 },
    ],
    rows: p.grupos.flatMap((g) => g.filas.map((f) => ({
      farm: g.label, pond: f.pond, label: f.label, closed: f.closedAt ?? "", lb: r(f.lb, 0),
      larva: f.elementos.larva, alim: f.elementos.alimento, insum: f.elementos.insumos, ind: f.elementos.indirectos, otros: f.elementos.otros,
      cargado: f.cargado, cos: f.aCosechas, mort: f.mortalidad, cie: f.cierre, saldo: f.saldo, desc: f.descuadre, diario: f.diarioSaldo,
      oper: r(f.operacional), costLb: r(f.costoLb, 3), estado: estadoCuadre(f).text,
    }))),
  };

  const cosechas: Sheet = {
    name: "Cosechas",
    columns: [
      { header: "Nº", key: "doc", width: 12 }, { header: "Fecha", key: "date", date: true, numFmt: "dd/mm/yyyy" },
      { header: "Camaronera", key: "farm", width: 24 }, { header: "Piscina", key: "pond" }, { header: "Tipo", key: "type" }, { header: "Presentación", key: "pres" },
      { header: "Libras", key: "lb", numFmt: N2 }, { header: "Costo", key: "cost", numFmt: N2 }, { header: "Costo por lb", key: "costLb", numFmt: N3 },
      { header: "Diario", key: "diario", numFmt: N2 }, { header: "ERP USD", key: "erp", numFmt: N2 }, { header: "ERP lb", key: "erpLb", numFmt: N2 },
      { header: "Estado en el ERP", key: "erpTxt", width: 30 }, { header: "Diferencias", key: "dif", width: 60 },
    ],
    rows: p.filas.flatMap((f) => f.cosechas.filter((h) => h.date >= p.desde && h.date <= p.hasta).map((h) => ({
      doc: h.doc, date: h.date, farm: p.farmLabel(f.farmId), pond: f.pond, type: h.tipo, pres: h.presentacion, lb: r(h.lb),
      cost: r(h.costo), costLb: r(h.costoLb, 3), diario: r(h.diario), erp: r(h.erpValor), erpLb: r(h.erpLb), erpTxt: h.erpTexto,
      dif: h.diferencias.map((d) => d.texto).join(" · "),
    }))),
  };

  const diferencias: Sheet = {
    name: "Qué no cuadra",
    columns: [
      { header: "Camaronera", key: "farm", width: 24 }, { header: "Piscina", key: "pond" }, { header: "Corrida", key: "label", width: 20 },
      { header: "Tipo", key: "nivel" }, { header: "Detalle", key: "texto", width: 80 }, { header: "Monto USD", key: "monto", numFmt: N2 },
    ],
    rows: p.filas.flatMap((f) => f.diferencias.map((d) => ({
      farm: p.farmLabel(f.farmId), pond: f.pond, label: f.label, nivel: d.nivel === "error" ? "Diferencia" : "Aviso", texto: d.texto, monto: d.monto ?? null,
    }))),
  };

  const buf = await toXlsx([corridas, cosechas, diferencias], `Cuadre de producción (${scopeInfo.label}) ${p.desde} a ${p.hasta}`);
  return xlsxResponse(buf, `cuadre-produccion-${scopeInfo.fileTag}-${p.desde}-${p.hasta}`);
}
