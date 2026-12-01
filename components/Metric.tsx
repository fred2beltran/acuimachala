import { fmt } from "@/lib/data";

/** Celda de una cuadrícula de métricas (`.metric-grid`). Fuera de rango: rojo y aviso para lector de pantalla. */
export function Metric({ label, value, bad = false, sub }: { label: string; value: string; bad?: boolean; sub?: string }) {
  return (
    <div className={`metric${bad ? " is-bad" : ""}`}>
      <dt>{label}</dt>
      <dd>{value}{bad && <span className="sr-only"> (fuera de rango)</span>}</dd>
      {sub && <dd className="metric-sub">{sub}</dd>}
    </div>
  );
}

/** Variación porcentual con flecha y signo (nunca solo color). */
export function Delta({ value }: { value: number }) {
  const up = value >= 0;
  return (
    <span className={`delta ${up ? "up" : "down"}`}>
      <span aria-hidden="true">{up ? "▲" : "▼"}</span> {up ? "+" : "−"}{fmt(Math.abs(value), 0)} %
    </span>
  );
}
