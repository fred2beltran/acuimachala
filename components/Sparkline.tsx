// Mini gráfico de tendencia (sin ejes). Decorativo: el número y el texto al lado dan el dato.
type Props = {
  values: number[];
  width?: number;
  height?: number;
  /** Línea de referencia (p. ej. oxígeno mínimo). */
  reference?: number;
  /** Rellena el área bajo la línea. */
  area?: boolean;
  className?: string;
};

export function Sparkline({ values, width = 96, height = 28, reference, area = false, className }: Props) {
  const ys = values.filter((v) => Number.isFinite(v));
  if (ys.length < 2) return <svg width={width} height={height} aria-hidden="true" className={`spark ${className ?? ""}`} />;
  const all = reference != null ? [...ys, reference] : ys;
  let min = Math.min(...all), max = Math.max(...all);
  if (min === max) { min -= 1; max += 1; }
  const p = 2;
  const x = (i: number) => p + (i / (ys.length - 1)) * (width - p * 2);
  const y = (v: number) => p + (1 - (v - min) / (max - min)) * (height - p * 2);
  const line = ys.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" className={`spark ${className ?? ""}`}>
      {reference != null && <line x1={0} x2={width} y1={y(reference)} y2={y(reference)} className="spark-ref" />}
      {area && <path d={`${line} L${x(ys.length - 1).toFixed(1)},${height} L${x(0).toFixed(1)},${height} Z`} className="spark-area" />}
      <path d={line} className="spark-line" />
      <circle cx={x(ys.length - 1)} cy={y(ys.at(-1)!)} r={2.2} className="spark-dot" />
    </svg>
  );
}
