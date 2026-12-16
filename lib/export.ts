// Tablas para exportar a Excel (y reutilizadas en el reporte imprimible).
// Funciones puras: reciben los datos ya leídos y devuelven hojas con columnas y filas.
import type { CycleKpis } from "./kpis";
import { docLabel, LEGACY_CATEGORIES, PAYMENT_METHODS, type RecordKind } from "./registro";

export type Column = { header: string; key: string; width?: number; numFmt?: string; date?: boolean };
export type Sheet = { name: string; columns: Column[]; rows: Record<string, unknown>[] };

const N0 = "#,##0";
const N1 = "#,##0.0";
const N2 = "#,##0.00";
const DATE = "dd/mm/yyyy";
const DATETIME = "dd/mm/yyyy hh:mm";

const PAYMENT: Record<string, string> = Object.fromEntries(PAYMENT_METHODS.filter(([v]) => v));
/** Texto de las columnas con código. */
const LABELS: Record<string, (v: unknown) => unknown> = {
  category: (v) => (typeof v === "string" ? LEGACY_CATEGORIES[v] ?? v : v),
  payment_method: (v) => (typeof v === "string" ? PAYMENT[v] ?? v : v),
  recurring: (v) => (v === true ? "Sí" : ""),
};

type ExportRow = Record<string, unknown> & {
  doc_number?: number | null;
  doc_prefix?: string | null;
  voided_at?: string | null;
  void_reason?: string | null;
};

type Raw = {
  cycle: { stocking_date: string; closed_at: string | null; larvae_stocked: number; hatchery?: string | null; ponds: { name: string; hectares: number | string } };
  feedings: ExportRow[];
  water: ExportRow[];
  samplings: ExportRow[];
  harvests: ExportRow[];
  expenses: ExportRow[];
  /** Todos los registros, con los anulados (si no viene, se usan los de arriba). */
  all?: { feedings: ExportRow[]; water: ExportRow[]; samplings: ExportRow[]; harvests: ExportRow[]; expenses: ExportRow[] };
};

const CONTROL: Column[] = [
  { header: "Nº", key: "numero", width: 12 },
  { header: "Estado", key: "estado", width: 28 },
];
/** Número de documento y estado (vigente o anulado con su motivo) de cada registro. */
const withDoc = (kind: RecordKind, rows: ExportRow[]) =>
  rows.map((r) => ({ ...r, numero: docLabel(kind, r.doc_number, r.doc_prefix), estado: r.voided_at ? `Anulado: ${r.void_reason ?? ""}` : "Vigente" }));

export const kpiRows = (k: CycleKpis) => [
  { indicador: "Días de cultivo", valor: k.daysOfCulture, fmt: N0 },
  { indicador: "Peso promedio (g)", valor: k.avgWeightG, fmt: N2 },
  { indicador: "Crecimiento (g/semana)", valor: k.weeklyGrowthG, fmt: N2 },
  { indicador: "Densidad de siembra (por m²)", valor: k.densityPerM2, fmt: N1 },
  { indicador: "Supervivencia (%)", valor: k.survivalPct, fmt: N1 },
  { indicador: k.populationSource === "cosecha" ? "Animales cosechados" : k.populationSource === "siembra" ? "Población (sembrada, sin conteo)" : "Población estimada", valor: k.population, fmt: N0 },
  { indicador: "Biomasa (lb)", valor: k.biomassLb, fmt: N0 },
  { indicador: "Alimento (kg)", valor: k.feedKg, fmt: N0 },
  { indicador: "FCR", valor: k.fcr, fmt: N2 },
  { indicador: "Costo total (USD)", valor: k.totalCost, fmt: N2 },
  { indicador: "Costo por libra (USD)", valor: k.costPerLb, fmt: N2 },
  { indicador: "Costo por ha·día (USD)", valor: k.costPerHaDay, fmt: N2 },
  { indicador: "Cosechado (lb)", valor: k.harvestedLb, fmt: N0 },
  { indicador: "Rendimiento (lb/ha)", valor: k.yieldLbHa, fmt: N0 },
  { indicador: "Ingresos (USD)", valor: k.revenue, fmt: N2 },
  { indicador: "Margen (USD)", valor: k.margin, fmt: N2 },
];

const finite = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const byKey = (k: string, desc = false) => (a: Record<string, unknown>, b: Record<string, unknown>) =>
  (desc ? -1 : 1) * String(a[k] ?? "").localeCompare(String(b[k] ?? ""));

/** Hojas de un ciclo: resumen + historial completo de cada registro. */
export function cycleSheets(company: string, raw: Raw, k: CycleKpis): Sheet[] {
  const c = raw.cycle;
  const resumen: Sheet = {
    name: "Resumen",
    columns: [{ header: "Indicador", key: "indicador", width: 28 }, { header: "Valor", key: "valor", width: 18 }],
    rows: [
      { indicador: "Empresa", valor: company },
      { indicador: "Piscina", valor: c.ponds.name },
      { indicador: "Hectáreas", valor: finite(c.ponds.hectares) },
      { indicador: "Fecha de siembra", valor: c.stocking_date },
      { indicador: "Fecha de cierre", valor: c.closed_at ?? "Abierto" },
      { indicador: "Larvas sembradas", valor: finite(c.larvae_stocked) },
      { indicador: "Laboratorio", valor: c.hatchery ?? "" },
      ...kpiRows(k).map(({ indicador, valor }) => ({ indicador, valor: valor == null || !Number.isFinite(valor) ? null : Math.round(valor * 100) / 100 })),
    ],
  };
  const sheet = (name: string, columns: Column[], rows: Record<string, unknown>[], sortKey: string): Sheet => ({
    name,
    columns,
    rows: [...rows].sort(byKey(sortKey)).map((r) => Object.fromEntries(columns.map((col) => [col.key, LABELS[col.key] ? LABELS[col.key](r[col.key]) ?? "" : col.numFmt && !col.date ? finite(r[col.key]) : r[col.key] ?? ""]))),
  });
  const all = raw.all ?? raw;
  return [
    resumen,
    sheet("Alimentación", [
      { header: "Fecha", key: "date", width: 12, date: true, numFmt: DATE },
      { header: "Kg", key: "kg", width: 10, numFmt: N2 },
      { header: "Marca", key: "brand", width: 18 },
      { header: "Costo (USD)", key: "cost", width: 12, numFmt: N2 },
      { header: "Sacos", key: "bags", width: 8, numFmt: N1 },
      { header: "Tipo o etapa", key: "feed_type", width: 16 },
      { header: "Proteína (%)", key: "protein_pct", width: 11, numFmt: N1 },
      { header: "Raciones", key: "rations", width: 9, numFmt: N0 },
      { header: "Forma", key: "method", width: 12 },
      { header: "Egreso de bodega", key: "warehouse_doc", width: 16 },
      { header: "Notas", key: "notes", width: 30 },
      ...CONTROL,
    ], withDoc("feedings", all.feedings), "date"),
    sheet("Calidad de agua", [
      { header: "Fecha y hora", key: "taken_at", width: 18, date: true, numFmt: DATETIME },
      { header: "Oxígeno (mg/L)", key: "oxygen_mg_l", width: 14, numFmt: N2 },
      { header: "pH", key: "ph", width: 8, numFmt: N2 },
      { header: "Temperatura (°C)", key: "temp_c", width: 16, numFmt: N1 },
      { header: "Salinidad (ppt)", key: "salinity_ppt", width: 14, numFmt: N1 },
      { header: "Recambio (%)", key: "water_exchange_pct", width: 12, numFmt: N1 },
      { header: "Secchi (cm)", key: "secchi_cm", width: 10, numFmt: N0 },
      { header: "Amonio (mg/L)", key: "ammonia_mg_l", width: 12, numFmt: N2 },
      { header: "Nitrito (mg/L)", key: "nitrite_mg_l", width: 12, numFmt: N2 },
      { header: "Alcalinidad (mg/L)", key: "alkalinity_mg_l", width: 14, numFmt: N0 },
      { header: "Notas", key: "notes", width: 30 },
      ...CONTROL,
    ], withDoc("water_readings", all.water), "taken_at"),
    sheet("Muestreos", [
      { header: "Fecha", key: "date", width: 12, date: true, numFmt: DATE },
      { header: "Peso promedio (g)", key: "avg_weight_g", width: 16, numFmt: N2 },
      { header: "Animales pesados", key: "sample_count", width: 14, numFmt: N0 },
      { header: "Peso de la muestra (g)", key: "sample_weight_g", width: 18, numFmt: N1 },
      { header: "Lances", key: "cast_count", width: 8, numFmt: N0 },
      { header: "Área atarraya (m²)", key: "cast_area_m2", width: 16, numFmt: N2 },
      { header: "Capturados", key: "cast_animals", width: 12, numFmt: N0 },
      { header: "Población estimada", key: "estimated_population", width: 18, numFmt: N0 },
      { header: "En muda (%)", key: "molting_pct", width: 11, numFmt: N0 },
      { header: "Intestino lleno (%)", key: "full_gut_pct", width: 15, numFmt: N0 },
      { header: "Muertos vistos", key: "mortality_count", width: 14, numFmt: N0 },
      { header: "Observaciones", key: "notes", width: 30 },
      ...CONTROL,
    ], withDoc("samplings", all.samplings), "date"),
    sheet("Cosechas", [
      { header: "Fecha", key: "date", width: 12, date: true, numFmt: DATE },
      { header: "Libras", key: "pounds", width: 12, numFmt: N0 },
      { header: "Talla (g)", key: "avg_weight_g", width: 10, numFmt: N1 },
      { header: "Precio estimado por lb (USD)", key: "price_per_lb", width: 16, numFmt: N2 },
      { header: "Costo de la corrida (USD)", key: "cost", width: 16, numFmt: N2 },
      { header: "% de la biomasa", key: "cost_pct", width: 12, numFmt: "0.00%" },
      { header: "Comprador", key: "buyer", width: 20 },
      { header: "Tipo", key: "harvest_type", width: 10 },
      { header: "Presentación", key: "presentation", width: 12 },
      { header: "Guía de remisión", key: "remission_guide", width: 20 },
      { header: "Notas", key: "notes", width: 30 },
      ...CONTROL,
    ], withDoc("harvests", all.harvests), "date"),
    sheet("Costos", [
      { header: "Fecha", key: "date", width: 12, date: true, numFmt: DATE },
      { header: "Categoría", key: "category", width: 16 },
      { header: "Etapa", key: "phase_code", width: 8 },
      { header: "Monto (USD)", key: "amount", width: 12, numFmt: N2 },
      { header: "Cantidad", key: "quantity", width: 10, numFmt: N2 },
      { header: "Unidad", key: "unit", width: 10 },
      { header: "Proveedor", key: "supplier", width: 18 },
      { header: "Forma de pago", key: "payment_method", width: 14 },
      { header: "N° de factura", key: "invoice_number", width: 20 },
      { header: "Recurrente", key: "recurring", width: 10 },
      { header: "Descripción", key: "note", width: 30 },
      ...CONTROL,
    ], withDoc("expenses", all.expenses), "date"),
  ];
}

export type SummaryRow = { pond: string; stocking_date: string; closed_at: string | null; hectares: number; k: CycleKpis };

/** Una fila por ciclo con sus indicadores (para el Excel del dashboard). */
export function summarySheet(rows: SummaryRow[]): Sheet {
  const r2 = (v: number | null) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
  return {
    name: "Ciclos",
    columns: [
      { header: "Piscina", key: "pond", width: 14 },
      { header: "Hectáreas", key: "ha", width: 10, numFmt: N2 },
      { header: "Siembra", key: "stocking_date", width: 12, date: true, numFmt: DATE },
      { header: "Cierre", key: "closed_at", width: 12, date: true, numFmt: DATE },
      { header: "Días", key: "days", width: 8, numFmt: N0 },
      { header: "Peso (g)", key: "weight", width: 10, numFmt: N2 },
      { header: "Crec. g/sem", key: "growth", width: 11, numFmt: N2 },
      { header: "Superv. %", key: "survival", width: 10, numFmt: N1 },
      { header: "Biomasa (lb)", key: "biomass", width: 12, numFmt: N0 },
      { header: "Alimento (kg)", key: "feed", width: 12, numFmt: N0 },
      { header: "FCR", key: "fcr", width: 8, numFmt: N2 },
      { header: "Costo (USD)", key: "cost", width: 12, numFmt: N2 },
      { header: "USD/lb", key: "cost_lb", width: 9, numFmt: N2 },
      { header: "USD/ha·día", key: "cost_ha_day", width: 11, numFmt: N2 },
      { header: "Cosechado (lb)", key: "harvested", width: 13, numFmt: N0 },
      { header: "Margen (USD)", key: "margin", width: 13, numFmt: N2 },
    ],
    rows: rows.map((r) => ({
      pond: r.pond, ha: r.hectares, stocking_date: r.stocking_date, closed_at: r.closed_at ?? "",
      days: r.k.daysOfCulture, weight: r2(r.k.avgWeightG), growth: r2(r.k.weeklyGrowthG), survival: r2(r.k.survivalPct),
      biomass: r2(r.k.biomassLb), feed: r2(r.k.feedKg), fcr: r2(r.k.fcr), cost: r2(r.k.totalCost), cost_lb: r2(r.k.costPerLb),
      cost_ha_day: r2(r.k.costPerHaDay), harvested: r2(r.k.harvestedLb), margin: r2(r.k.margin),
    })),
  };
}

/** Fecha "YYYY-MM-DD" o ISO a Date para que Excel la trate como fecha. Las horas quedan en hora de Ecuador. */
export function toExcelDate(v: unknown, tzOffsetHours = -5): Date | null {
  if (typeof v !== "string" || v === "") return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return new Date(v + "T00:00:00Z");
  const t = Date.parse(v);
  // Excel no guarda zona horaria: se escribe la hora local como si fuera UTC.
  return Number.isNaN(t) ? null : new Date(t + tzOffsetHours * 3_600_000);
}

/** Nombre de archivo seguro: "Acuimachala-PS-03-2026-09-28.xlsx". */
export const fileName = (...parts: string[]) =>
  parts.map((p) => p.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-|-$/g, "")).filter(Boolean).join("-");
