"use client";
import { useFormStatus } from "react-dom";

type Props = {
  children: React.ReactNode;
  /** Texto mientras se envía. */
  pending?: string;
  /** Si se da, pide confirmación antes de enviar. */
  confirm?: string;
  className?: string;
};

/** Botón de formulario que se bloquea y dice "Guardando…" mientras el servidor responde. Evita registros duplicados por doble toque. */
export function SubmitButton({ children, pending = "Guardando…", confirm, className }: Props) {
  const { pending: busy } = useFormStatus();
  return (
    <button
      className={className}
      disabled={busy}
      aria-busy={busy}
      onClick={(e) => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
    >
      {busy ? <><span className="spinner" aria-hidden="true" />{pending}</> : children}
    </button>
  );
}
