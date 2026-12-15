// Listado de diarios del mes (pantalla /diarios): una fila por diario, sin acceso a datos.
// Vista «Diarios»: el descargo de bodega es un diario por mes (lote) y lo demás, un diario por movimiento.
// Vista «Movimientos»: cada movimiento, también los descargos que van dentro del diario del mes.
import { SOURCES, sourceDoc, type Source } from "./diarios";

export type ListaEstado = "pendiente" | "erp" | "revisar" | "anulado";
export type Fila = {
  /** Lo que abre el panel de detalle (?ver=): diario-<tipo> o mov-<id>. */
  key: string;
  vista: "diario" | "movimiento" | "ambas";
  source: Source;
  tipo: string;
  doc: string;
  fecha: string;
  detalle: string;
  valor: number;
  estado: ListaEstado;
  estadoTexto: string;
  /** Asiento del ERP y una nota corta (estado en el ERP, partes). */
  asiento: string | null;
  asientoNota: string | null;
  /** Por qué hay que revisarlo. */
  motivo: string | null;
};

export const ESTADO_CLS: Record<ListaEstado, string> = { pendiente: "amarillo", erp: "verde", revisar: "rojo", anulado: "neutral" };

type Entry = {
  id: string; source: Source; date: string; doc: string | null; description: string | null; status: string; missing: string | null;
  total_debit: number | string; total_credit: number | string; exported_at: string | null;
};
type Journal = { asto_code: string | null; status: string; info?: { estado?: string; estado_nombre?: string } | null };

const r2 = (v: number) => Math.round(v * 100) / 100;
const estadoErp = (j: Journal) => j.info?.estado ?? "MY";
const nombreErp = (j: Journal) => j.info?.estado_nombre ?? (estadoErp(j) === "MY" ? "Mayorizado" : estadoErp(j));

function porEnviar(erpOn: boolean) { return erpOn ? "Por enviar" : "Por exportar"; }

/** Estado de un movimiento en el listado. */
export function estadoMovimiento(e: Entry, j: Journal | undefined, erpOn: boolean): Pick<Fila, "estado" | "estadoTexto" | "motivo"> {
  const vivo = j && j.status !== "anulado" ? j : undefined;
  if (e.status === "anulado") {
    if (vivo) return { estado: "revisar", estadoTexto: "Revisar", motivo: `Movimiento anulado con el asiento ${vivo.asto_code ?? ""} vigente en el ERP` };
    return { estado: "anulado", estadoTexto: "Anulado", motivo: null };
  }
  if (e.status === "incompleto" && !e.exported_at) return { estado: "revisar", estadoTexto: "Faltan cuentas", motivo: e.missing ?? "Faltan cuentas contables" };
  if (vivo && estadoErp(vivo) !== "MY") return { estado: "revisar", estadoTexto: "Revisar en el ERP", motivo: `El asiento ${vivo.asto_code ?? ""} está ${nombreErp(vivo).toLowerCase()} en el ERP` };
  if (r2(Number(e.total_debit)) !== r2(Number(e.total_credit))) return { estado: "revisar", estadoTexto: "No cuadra", motivo: "El débito no es igual al crédito" };
  if (e.exported_at) return { estado: "erp", estadoTexto: vivo || erpOn ? "En el ERP" : "Exportado", motivo: null };
  return { estado: "pendiente", estadoTexto: porEnviar(erpOn), motivo: null };
}

/**
 * Filas del listado. `journalOf`: asiento de cada movimiento; `batchJournals`: asientos de los diarios por lote
 * (descargo), por tipo; `isBatch`: qué tipos van en un diario por mes.
 */
export function filasDiarios(a: {
  month: string; to: string; entries: Entry[]; erpOn: boolean; isBatch: (s: Source) => boolean;
  journalOf: (entryId: string) => Journal | undefined; batchJournals: (s: Source) => Journal[];
}): Fila[] {
  const out: Fila[] = [];
  const tipos = [...new Set(a.entries.map((e) => e.source))];
  for (const e of a.entries) {
    const lote = a.isBatch(e.source);
    const j = a.journalOf(e.id);
    const vivo = j && j.status !== "anulado" ? j : undefined;
    out.push({
      key: `mov-${e.id}`, vista: lote ? "movimiento" : "ambas", source: e.source, tipo: SOURCES[e.source] ?? e.source,
      doc: e.doc ?? "—", fecha: e.date, detalle: e.description ?? "", valor: r2(Number(e.total_debit)),
      ...estadoMovimiento(e, j, a.erpOn),
      asiento: vivo?.asto_code ?? null, asientoNota: vivo ? nombreErp(vivo) : j ? "Asiento anulado" : null,
    });
  }
  for (const s of tipos.filter(a.isBatch)) {
    const own = a.entries.filter((e) => e.source === s);
    const live = own.filter((e) => e.status !== "anulado");
    const pend = live.filter((e) => !e.exported_at);
    const faltan = pend.filter((e) => e.status === "incompleto");
    const asientos = a.batchJournals(s).filter((j) => j.status !== "anulado" && j.asto_code);
    const raro = asientos.find((j) => estadoErp(j) !== "MY");
    const debit = r2(live.reduce((t, e) => t + Number(e.total_debit), 0));
    const credit = r2(live.reduce((t, e) => t + Number(e.total_credit), 0));
    let st: Pick<Fila, "estado" | "estadoTexto" | "motivo">;
    if (live.length === 0) st = { estado: "anulado", estadoTexto: "Anulado", motivo: null };
    else if (faltan.length) st = { estado: "revisar", estadoTexto: "Faltan cuentas", motivo: `${faltan.length} ${faltan.length === 1 ? "movimiento sin cuentas contables" : "movimientos sin cuentas contables"}` };
    else if (raro) st = { estado: "revisar", estadoTexto: "Revisar en el ERP", motivo: `El asiento ${raro.asto_code} está ${nombreErp(raro).toLowerCase()} en el ERP` };
    else if (debit !== credit) st = { estado: "revisar", estadoTexto: "No cuadra", motivo: "El débito no es igual al crédito" };
    else if (pend.length) st = { estado: "pendiente", estadoTexto: porEnviar(a.erpOn), motivo: null };
    else st = { estado: "erp", estadoTexto: asientos.length || a.erpOn ? "En el ERP" : "Exportado", motivo: null };
    const ultimo = asientos.at(-1);
    out.push({
      key: `diario-${s}`, vista: "diario", source: s, tipo: SOURCES[s] ?? s, doc: sourceDoc(a.month, s), fecha: a.to,
      detalle: `${live.length} ${live.length === 1 ? "movimiento" : "movimientos"} del mes${pend.length && live.length !== pend.length ? ` · ${pend.length} sin enviar` : ""}`,
      valor: debit, ...st,
      asiento: ultimo?.asto_code ?? null,
      asientoNota: ultimo ? (asientos.length > 1 ? `${asientos.length} partes` : nombreErp(ultimo)) : null,
    });
  }
  return out;
}

/** Busca en documento, detalle, tipo, asiento y valor (sin tildes ni mayúsculas). */
export function coincide(f: Fila, q: string): boolean {
  const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const t = norm(q.trim());
  if (!t) return true;
  return norm([f.doc, f.detalle, f.tipo, f.asiento ?? "", f.motivo ?? "", f.valor.toFixed(2), f.valor.toLocaleString("es-EC", { minimumFractionDigits: 2, maximumFractionDigits: 2 }), f.estadoTexto].join(" ")).includes(t);
}
