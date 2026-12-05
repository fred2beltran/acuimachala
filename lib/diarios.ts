// Diarios contables por movimiento (migración 0024): utilidades sin acceso a datos.

export const SOURCES = { descargo: "Descargo de bodega", siembra: "Siembra" } as const;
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
