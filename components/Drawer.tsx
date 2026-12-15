"use client";
// Panel lateral (en el celular, hoja que sube desde abajo). Se abre por la dirección
// (?piscina=…), así que se puede compartir el enlace y el botón Atrás lo cierra.
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

type Props = { title: string; closeHref: string; children: React.ReactNode; /** Más ancho en computadora (tablas de detalle). */ wide?: boolean };

export function Drawer({ title, closeHref, children, wide = false }: Props) {
  const router = useRouter();
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);

  useEffect(() => {
    opener.current = document.activeElement;
    panel.current?.focus();
    const body = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = body;
      (opener.current as HTMLElement | null)?.focus?.();
    };
  }, []);

  const close = () => router.push(closeHref, { scroll: false });

  function onKey(e: React.KeyboardEvent) {
    if (e.key === "Escape") { e.preventDefault(); close(); return; }
    if (e.key !== "Tab" || !panel.current) return;
    // Mantiene el foco dentro del panel mientras está abierto.
    const f = panel.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])');
    if (f.length === 0) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  return (
    <div className="drawer-root" onKeyDown={onKey}>
      <div className="drawer-backdrop" onClick={close} />
      <div ref={panel} className={`drawer${wide ? " drawer-wide" : ""}`} role="dialog" aria-modal="true" aria-labelledby="drawer-title" tabIndex={-1}>
        <header className="drawer-head">
          <h2 id="drawer-title">{title}</h2>
          <button type="button" className="icon-btn" onClick={close} aria-label="Cerrar">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
          </button>
        </header>
        <div className="drawer-body">{children}</div>
      </div>
    </div>
  );
}
