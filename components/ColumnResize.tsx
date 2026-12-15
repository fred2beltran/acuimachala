"use client";
import { useEffect, useRef, useState } from "react";

/**
 * Anchos de columnas que el usuario agranda y achica (Freddy, 2026-12-15). Se guardan en el navegador con `key`.
 * La tabla usa `table-layout: fixed` (clase .tabla-ajustable): la columna sin ancho (null) se queda con el resto,
 * así la tabla cabe en la pantalla sin barra horizontal.
 */
export function useColumnWidths<K extends string>(key: string, defaults: Record<K, number | null>) {
  const [w, setW] = useState(defaults);
  useEffect(() => {
    try { const g = localStorage.getItem(key); if (g) setW({ ...defaults, ...JSON.parse(g) }); } catch { /* sin almacenamiento */ }
  }, [key]); // defaults: valor de fábrica, no cambia
  const save = (n: Record<K, number | null>) => { try { localStorage.setItem(key, JSON.stringify(n)); } catch { /* sin almacenamiento */ } };
  const set = (col: K, v: number | null) => setW((cur) => { const n = { ...cur, [col]: v }; save(n); return n; });
  const reset = () => { setW(defaults); try { localStorage.removeItem(key); } catch { /* sin almacenamiento */ } };
  const changed = (Object.keys(defaults) as K[]).some((k) => w[k] !== defaults[k]);
  return { widths: w, set, reset, changed };
}

/**
 * Asa en el borde derecho de un encabezado: arrastrar cambia el ancho; doble clic vuelve al de fábrica; con el teclado,
 * flechas izquierda/derecha (separador de ventana, accesible).
 */
export function ColResizer({ label, width, min = 56, max = 720, onChange, onReset }: {
  label: string; width: number | null; min?: number; max?: number; onChange: (w: number) => void; onReset: () => void;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const clamp = (v: number) => Math.round(Math.min(max, Math.max(min, v)));
  const current = () => width ?? ref.current?.parentElement?.getBoundingClientRect().width ?? 160;

  const onPointerDown = (e: React.PointerEvent<HTMLSpanElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const start = current();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    document.body.classList.add("col-resizing");
    const move = (ev: PointerEvent) => onChange(clamp(start + ev.clientX - startX));
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      document.body.classList.remove("col-resizing");
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  return (
    <span
      ref={ref}
      className="col-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label={`Ancho de la columna ${label}`}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width ?? undefined}
      tabIndex={0}
      title="Arrastra para cambiar el ancho; doble clic para volver al normal"
      onPointerDown={onPointerDown}
      onDoubleClick={onReset}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          onChange(clamp(current() + (e.key === "ArrowRight" ? 16 : -16)));
        } else if (e.key === "Home" || e.key === "Escape") { e.preventDefault(); onReset(); }
      }}
    />
  );
}
