// Diarios contables por movimiento (migración 0024): utilidades sin acceso a datos.

export const SOURCES = { descargo: "Descargo de bodega", siembra: "Siembra", cosecha: "Cosecha", transferencia: "Transferencia de juveniles", prorrateo: "Prorrateo", valor_razonable: "Valor razonable (NIC 41)", ajuste_corrida: "Mortalidad y cierre de corrida" } as const;
export type Source = keyof typeof SOURCES;

export const ENTRY_STATUS: Record<string, { text: string; cls: string }> = {
  listo: { text: "Listo", cls: "verde" },
  incompleto: { text: "Incompleto", cls: "amarillo" },
  anulado: { text: "Anulado", cls: "neutral" },
  exportado: { text: "Exportado", cls: "verde" },
};
export const entryStatus = (e: { status: string; exported_at: string | null }) =>
  ENTRY_STATUS[e.exported_at ? "exportado" : e.status] ?? ENTRY_STATUS.incompleto;

/** "2026-12" (o una fecha) → primer y último día del mes. Sin valor válido, el mes de `today`. */
export function monthRange(v: string, today = new Date().toISOString().slice(0, 10)): { month: string; from: string; to: string } {
  const m = /^(\d{4})-(\d{2})/.exec(v) ?? /^(\d{4})-(\d{2})/.exec(today)!;
  const y = Number(m[1]);
  const mo = Math.min(Math.max(Number(m[2]), 1), 12);
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const mm = String(mo).padStart(2, "0");
  return { month: `${y}-${mm}`, from: `${y}-${mm}-01`, to: `${y}-${mm}-${String(last).padStart(2, "0")}` };
}

type Line = { debit: number | string; credit: number | string };
const r2 = (v: number) => Math.round(v * 100) / 100;
/** Totales y si cumple partida doble. */
export function entryTotals(lines: Line[]) {
  const debit = r2(lines.reduce((s, l) => s + Number(l.debit || 0), 0));
  const credit = r2(lines.reduce((s, l) => s + Number(l.credit || 0), 0));
  return { debit, credit, balanced: debit === credit };
}

export type MonthLine = {
  account_code: string | null; account_name: string | null; cost_center_code: string | null;
  debit: number | string; credit: number | string;
};
export type ConsolidatedLine = { line_no: number; account_code: string | null; account_name: string | null; cost_center_code: string | null; debit: number; credit: number };

/**
 * Suma las líneas de un diario: agrupa por lado (debe/haber), cuenta y centro de costo, así cada línea conserva
 * su centro (las líneas sin centro se juntan por cuenta). Primero el debe, luego el haber, por cuenta y centro.
 */
export function consolidateMonth(lines: MonthLine[]): ConsolidatedLine[] {
  const acc = new Map<string, Omit<ConsolidatedLine, "line_no">>();
  for (const l of lines) {
    const d = Number(l.debit || 0);
    const c = Number(l.credit || 0);
    for (const [side, amt] of [["D", d], ["C", c]] as const) {
      if (!amt) continue;
      const center = l.cost_center_code || null;
      const key = `${side}|${l.account_code ?? ""}|${center ?? ""}`;
      const cur = acc.get(key) ?? { account_code: l.account_code, account_name: l.account_name, cost_center_code: center, debit: 0, credit: 0 };
      if (side === "D") cur.debit = r2(cur.debit + amt); else cur.credit = r2(cur.credit + amt);
      if (!cur.account_name && l.account_name) cur.account_name = l.account_name;
      acc.set(key, cur);
    }
  }
  const cmp = (a?: string | null, b?: string | null) => (a ?? "\uffff").localeCompare(b ?? "\uffff", "en", { numeric: true });
  return [...acc.values()]
    .sort((a, b) => Number(b.debit > 0) - Number(a.debit > 0) || cmp(a.account_code, b.account_code) || cmp(a.cost_center_code, b.cost_center_code))
    .map((l, i) => ({ line_no: i + 1, ...l }));
}

export const isSource = (v: unknown): v is Source => typeof v === "string" && Object.hasOwn(SOURCES, v);

/**
 * Diarios previos para el ERP: uno por tipo de movimiento en el mes (Descargo de bodega, Siembra, Prorrateo…),
 * en el orden de SOURCES. Cada uno suma las líneas de sus movimientos con consolidateMonth.
 */
export function journalsBySource<T extends MonthLine>(lines: (T & { source: string })[]): { source: Source; lines: ConsolidatedLine[] }[] {
  const by = new Map<string, T[]>();
  for (const l of lines) by.set(l.source, [...(by.get(l.source) ?? []), l]);
  const order = Object.keys(SOURCES) as Source[];
  return [...by.keys()]
    .sort((a, b) => (order.indexOf(a as Source) + 1 || 99) - (order.indexOf(b as Source) + 1 || 99))
    .map((source) => ({ source: source as Source, lines: consolidateMonth(by.get(source)!) }));
}

/** Estado del diario del mes según sus movimientos (sin los anulados). */
export function monthStatus(entries: { status: string; exported_at: string | null }[]): { text: string; cls: string } {
  const live = entries.filter((e) => e.status !== "anulado");
  if (live.length === 0) return { text: "Sin movimientos", cls: "neutral" };
  if (live.every((e) => e.exported_at)) return ENTRY_STATUS.exportado;
  if (live.some((e) => e.status === "incompleto" && !e.exported_at)) return ENTRY_STATUS.incompleto;
  return ENTRY_STATUS.listo;
}

/** "2026-12" → "Diario 12/2026". */
export const monthDoc = (month: string) => `Diario ${month.slice(5, 7)}/${month.slice(0, 4)}`;
/** "2026-12", "siembra" → "Diario Siembra 12/2026". */
export const sourceDoc = (month: string, source: string) =>
  `Diario ${SOURCES[source as Source] ?? source} ${month.slice(5, 7)}/${month.slice(0, 4)}`;
