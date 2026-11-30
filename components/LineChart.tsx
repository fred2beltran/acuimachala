// Gráfico de línea en SVG, dibujado en el servidor (sin librerías).
import type { Point } from "@/lib/series";

type Props = {
  title: string;
  unit: string;
  points: Point[];
  /** Líneas de referencia (p. ej. el mínimo de oxígeno). */
  thresholds?: { value: number; label: string }[];
  digits?: number;
};

const W = 520, H = 220, L = 52, R = 12, T = 16, B = 30;

export function LineChart({ title, unit, points, thresholds = [], digits = 1 }: Props) {
  if (points.length === 0) {
    return (
      <figure className="chart">
        <figcaption>{title}</figcaption>
        <p className="muted">Sin registros todavía.</p>
      </figure>
    );
  }
  const ys = [...points.map((p) => p.y), ...thresholds.map((t) => t.value)];
  let min = Math.min(...ys), max = Math.max(...ys);
  if (min === max) { min -= 1; max += 1; }
  const pad = (max - min) * 0.08;
  min = Math.max(0, min - pad); max += pad;

  const t0 = Date.parse(points[0].x), t1 = Date.parse(points[points.length - 1].x);
  const span = Math.max(1, t1 - t0);
  const sx = (x: string) => (points.length === 1 ? L + (W - L - R) / 2 : L + ((Date.parse(x) - t0) / span) * (W - L - R));
  const sy = (y: number) => T + (1 - (y - min) / (max - min)) * (H - T - B);
  const path = points.map((p, i) => `${i ? "L" : "M"}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join(" ");
  const ticks = [min, (min + max) / 2, max];
  const last = points[points.length - 1];
  const f = (n: number) => n.toLocaleString("es-EC", { maximumFractionDigits: digits });

  return (
    <figure className="chart">
      <figcaption>
        {title} <span className="muted">· último: <b>{f(last.y)} {unit}</b></span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}, ${points.length} puntos, último ${f(last.y)} ${unit}`}>
        {ticks.map((v, i) => (
          <g key={i}>
            <line x1={L} x2={W - R} y1={sy(v)} y2={sy(v)} className="grid-line" />
            <text x={L - 6} y={sy(v) + 4} textAnchor="end" className="axis">{f(v)}</text>
          </g>
        ))}
        {thresholds.map((t, i) => (
          <g key={`t${i}`}>
            <line x1={L} x2={W - R} y1={sy(t.value)} y2={sy(t.value)} className="threshold" />
            <text x={W - R} y={sy(t.value) - 4} textAnchor="end" className="threshold-label">{t.label}</text>
          </g>
        ))}
        <text x={L} y={H - 8} className="axis">{points[0].x}</text>
        {points.length > 1 && <text x={W - R} y={H - 8} textAnchor="end" className="axis">{last.x}</text>}
        <path d={path} className="series" />
        {points.length <= 40 && points.map((p, i) => <circle key={i} cx={sx(p.x)} cy={sy(p.y)} r={2.5} className="dot"><title>{`${p.x}: ${f(p.y)} ${unit}`}</title></circle>)}
      </svg>
    </figure>
  );
}
