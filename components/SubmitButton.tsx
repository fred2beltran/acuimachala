"use client";
import { useFormStatus } from "react-dom";

type Props = {
  children: React.ReactNode;
  /** Texto mientras se envía. */
  pending?: string;
  /** Si se da, pide confirmación antes de enviar. */
  confirm?: string;
  className?: string;
  /** Bloqueado aunque no se esté enviando (por ejemplo, faltan datos). */
  disabled?: boolean;
};

/** Botón de formulario que se bloquea y dice "Guardando…" mientras el servidor responde. Evita registros duplicados por doble toque. */
export function SubmitButton({ children, pending = "Guardando…", confirm, className, disabled }: Props) {
  const { pending: busy } = useFormStatus();
  return (
    <button
      className={className}
      disabled={busy || disabled}
      aria-busy={busy}
      onClick={(e) => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
    >
      {busy ? <><span className="spinner" aria-hidden="true" />{pending}</> : children}
    </button>
  );
}
