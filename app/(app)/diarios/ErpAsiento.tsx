import { Metric } from "@/components/Metric";
import { fmt } from "@/lib/data";
import { fmtDate, fmtDateTime } from "@/lib/format";

/** Lo que guarda erp_journals (y su info leída del ERP, migración 0064). */
export type ErpJournal = {
  id: string; part: number; asto_code: string | null; tidu: string; total: number; lines: number; sent_at: string;
  info?: {
    tipo?: string; tipo_nombre?: string | null; fecha?: string | null; estado?: string; estado_nombre?: string; total?: number;
    usuario?: string | null; grabado?: string | null; lineas?: number; mayorizados?: number;
  } | null;
};

/**
 * Información del asiento en el ERP para el usuario (Freddy, 2026-12-15): diario, código, fecha, estado, valor, líneas,
 * movimientos de inventario que contabiliza y quién lo grabó y cuándo. Estado distinto de mayorizado: en rojo.
 */
export function ErpAsiento({ j, inventario, lote = false }: { j: ErpJournal; inventario: boolean; lote?: boolean }) {
  const i = j.info ?? {};
  const estado = i.estado ?? "MY";
  const nombre = i.estado_nombre ?? (estado === "MY" ? "Mayorizado" : estado);
  const tipo = [i.tipo ?? j.tidu, i.tipo_nombre].filter(Boolean).join(" · ");
  const grabado = i.grabado ?? j.sent_at;
  return (
    <dl className="metric-grid metric-grid-4" aria-label={`Asiento ${j.asto_code ?? ""} en el ERP`}>
      <Metric label={`Asiento en el ERP${lote && j.part > 1 ? ` (parte ${j.part})` : ""}`} value={j.asto_code ?? "—"} sub={tipo} />
      <Metric label="Fecha del asiento" value={i.fecha ? fmtDate(i.fecha, { year: true }) : "—"} sub={`Estado: ${nombre}`} bad={estado !== "MY"} />
      <Metric label="Valor" value={`USD ${fmt(Number(i.total ?? j.total), 2)}`} sub={`${i.lineas ?? j.lines} líneas`} />
      <Metric label="Grabado" value={fmtDateTime(grabado)} sub={[i.usuario ? `por ${i.usuario}` : "", inventario && i.mayorizados != null ? `${i.mayorizados} ${i.mayorizados === 1 ? "movimiento de inventario mayorizado" : "movimientos de inventario mayorizados"}` : ""].filter(Boolean).join(" · ")} />
    </dl>
  );
}
