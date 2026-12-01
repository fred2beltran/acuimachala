"use client";
// Gráfico de línea en SVG, sin librerías. Se puede tocar o recorrer con las flechas del
// teclado para ver la fecha y el valor de cada punto. Debajo, los mismos datos en tabla.
import { useState } from "react";
import type { Point } from "@/lib/series";
import { fmtDate } from "@/lib/format";

type Props = {
  title: string;
  unit: string;
  points: Point[];
  /** Líneas de referencia (p. ej. el mínimo de oxígeno). */
  thresholds?: { value: number; label: string }[];
  /** Franja del rango aceptable; sin "to" llega hasta arriba, sin "from" desde abajo. */
  band?: { from?: number; to?: number };
  digits?: number;
};

const W = 520, H = 220, L = 52, R = 12, T = 16, B = 30;

export function LineChart({ title, unit, points, thresholds = [], band, digits = 1 }: Props) {
  const [sel, setSel] = useState<number | null>(null);
  const f = (n: number) => n.toLocaleString("es-EC", { maximumFractionDigits: digits });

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
  const sy = (y: number) => T + (1 - (Math.min(max, Math.max(min, y)) - min) / (max - min)) * (H - T - B);
  const path = points.map((p, i) => `${i ? "L" : "M"}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join(" ");
  const ticks = [min, (min + max) / 2, max];
  const last = points[points.length - 1];
  const cur = sel != null ? points[sel] : null;

  // Punto más cercano a donde se tocó (en coordenadas del dibujo).
  function pick(e: React.PointerEvent<SVGSVGElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * W;
    let best = 0;
    points.forEach((p, i) => { if (Math.abs(sx(p.x) - x) < Math.abs(sx(points[best].x) - x)) best = i; });
    setSel(best);
  }
  function onKey(e: React.KeyboardEvent<SVGSVGElement>) {
    const n = points.length;
    const map: Record<string, number> = { ArrowLeft: (sel ?? n) - 1, ArrowRight: (sel ?? -1) + 1, Home: 0, End: n - 1 };
    if (e.key in map) { e.preventDefault(); setSel(Math.max(0, Math.min(n - 1, map[e.key]))); }
    if (e.key === "Escape") setSel(null);
  }

  // Burbuja con fecha y valor, sin salirse del dibujo.
  const tipW = 150, tipH = 40;
  const tip = cur && (() => {
    const cx = sx(cur.x), cy = sy(cur.y);
    const x = Math.min(W - R - tipW, Math.max(L, cx - tipW / 2));
    const y = cy - tipH - 10 < T ? cy + 12 : cy - tipH - 10;
    return { cx, cy, x, y };
  })();

  return (
    <figure className="chart">
      <figcaption>
        {title} <span className="muted">· último: <b>{f(last.y)} {unit}</b></span>
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        tabIndex={0}
        aria-label={`${title}: ${points.length} registros, último ${f(last.y)} ${unit} el ${fmtDate(last.x)}. Usa las flechas para recorrer los puntos.`}
        onPointerDown={pick}
        onPointerMove={(e) => (e.pointerType === "mouse" || e.buttons) && pick(e)}
        onPointerLeave={(e) => e.pointerType === "mouse" && setSel(null)}
        onKeyDown={onKey}
        onBlur={() => setSel(null)}
      >
        {band && (
          <rect
            x={L} width={W - L - R}
            y={sy(band.to ?? max)} height={Math.max(0, sy(band.from ?? min) - sy(band.to ?? max))}
            className="band"
          />
        )}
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
        <text x={L} y={H - 8} className="axis">{fmtDate(points[0].x, { year: false })}</text>
        {points.length > 1 && <text x={W - R} y={H - 8} textAnchor="end" className="axis">{fmtDate(last.x, { year: false })}</text>}
        <path d={path} className="series" />
        {points.length <= 60 && points.map((p, i) => <circle key={i} cx={sx(p.x)} cy={sy(p.y)} r={3} className="dot" />)}
        {tip && cur && (
          <g className="tip" aria-hidden="true">
            <line x1={tip.cx} x2={tip.cx} y1={T} y2={H - B} className="guide" />
            <circle cx={tip.cx} cy={tip.cy} r={6} className="dot-active" />
            <rect x={tip.x} y={tip.y} width={tipW} height={tipH} rx={6} className="tip-box" />
            <text x={tip.x + 10} y={tip.y + 16} className="tip-date">{fmtDate(cur.x)}</text>
            <text x={tip.x + 10} y={tip.y + 33} className="tip-value">{f(cur.y)} {unit}</text>
          </g>
        )}
      </svg>
      <p className="sr-only" aria-live="polite">{cur ? `${fmtDate(cur.x)}: ${f(cur.y)} ${unit}` : ""}</p>
      <details className="chart-data no-print">
        <summary>Ver datos</summary>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Fecha</th><th className="num">{title} ({unit})</th></tr></thead>
            <tbody>{[...points].reverse().map((p, i) => <tr key={i}><td>{fmtDate(p.x)}</td><td className="num">{f(p.y)}</td></tr>)}</tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
