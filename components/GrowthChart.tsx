// Curva de crecimiento: peso promedio frente a días de cultivo, con la curva de
// referencia punteada. SVG sin librerías; debajo, los mismos datos en tabla.
import { fmt } from "@/lib/data";
import { weightAt, type GrowthPoint } from "@/lib/crecimiento";

type Props = {
  title: string;
  points: GrowthPoint[];
  reference?: { label: string; points: GrowthPoint[] } | null;
};

const W = 520, H = 220, L = 40, R = 14, T = 14, B = 28;

export function GrowthChart({ title, points, reference }: Props) {
  const ref = reference?.points ?? [];
  if (points.length === 0 && ref.length === 0) {
    return (
      <figure className="chart growth-chart">
        <figcaption>{title}</figcaption>
        <p className="muted">Sin muestreos todavía.</p>
      </figure>
    );
  }
  const all = [...points, ...ref];
  const maxD = Math.max(7, ...all.map((p) => p.d));
  // Tope del eje en un número redondo (par), para que las marcas sean enteras.
  const maxW = Math.ceil((Math.max(1, ...all.map((p) => p.w)) * 1.05) / 2) * 2;
  const sx = (d: number) => L + (d / maxD) * (W - L - R);
  const sy = (w: number) => T + (1 - w / maxW) * (H - T - B);
  const line = (ps: GrowthPoint[]) => ps.map((p, i) => `${i ? "L" : "M"}${sx(p.d).toFixed(1)},${sy(p.w).toFixed(1)}`).join(" ");
  const yTicks = [0, maxW / 2, maxW];
  const step = maxD > 90 ? 30 : maxD > 40 ? 15 : 7;
  const xTicks = Array.from({ length: Math.floor(maxD / step) + 1 }, (_, i) => i * step);
  const last = points.at(-1);
  const days = [...new Set(all.map((p) => p.d))].sort((a, b) => a - b);
  const own = new Map(points.map((p) => [p.d, p.w]));

  return (
    <figure className="chart growth-chart">
      <figcaption>
        {title}
        {last && <span className="muted"> · último: <b>{fmt(last.w, 1)} g</b> al día {last.d}</span>}
      </figcaption>
      <ul className="chart-legend">
        {points.length > 0 && <li><span className="key key-series" aria-hidden="true" />Esta corrida</li>}
        {reference && ref.length > 0 && <li><span className="key key-ref" aria-hidden="true" />{reference.label}</li>}
      </ul>
      <svg viewBox={`0 0 ${W} ${H}`} role="img"
        aria-label={`${title}. ${last ? `Último muestreo ${fmt(last.w, 1)} gramos al día ${last.d}.` : "Sin muestreos de esta corrida."}${reference && ref.length ? ` Referencia: ${reference.label}.` : ""}`}>
        {yTicks.map((v, i) => (
          <g key={`y${i}`}>
            <line x1={L} x2={W - R} y1={sy(v)} y2={sy(v)} className="grid-line" />
            <text x={L - 6} y={sy(v) + 4} textAnchor="end" className="axis">{fmt(v)}</text>
          </g>
        ))}
        {xTicks.map((d) => <text key={`x${d}`} x={sx(d)} y={H - 8} textAnchor="middle" className="axis">{d}</text>)}
        {ref.length > 1 && <path d={line(ref)} className="series-ref" />}
        {points.length > 1 && <path d={line(points)} className="series" />}
        {points.map((p) => <circle key={p.d} cx={sx(p.d)} cy={sy(p.w)} r={3} className="dot" />)}
      </svg>
      <details className="chart-data no-print">
        <summary>Ver datos</summary>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Día</th>{points.length > 0 && <th className="num">Esta corrida (g)</th>}{ref.length > 0 && <th className="num">Referencia (g)</th>}</tr></thead>
            <tbody>
              {days.map((d) => {
                const r = weightAt(ref, d);
                return (
                  <tr key={d}>
                    <td>{d}</td>
                    {points.length > 0 && <td className="num">{own.has(d) ? fmt(own.get(d)!, 2) : "—"}</td>}
                    {ref.length > 0 && <td className="num">{r == null ? "—" : fmt(r, 2)}</td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
