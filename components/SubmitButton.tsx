"use client";
import { useEffect, useState } from "react";
import { useFormStatus } from "react-dom";

const STALL_MS = 15_000;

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

/**
 * Botón de formulario que se bloquea y dice "Guardando…" mientras el servidor responde.
 * Evita registros duplicados por doble toque y, si la respuesta se demora más de 15 s
 * (p. ej. un microcorte al recibir la redirección), ofrece recargar la página para ver el estado real.
 */
export function SubmitButton({ children, pending = "Guardando…", confirm, className, disabled }: Props) {
  const { pending: busy } = useFormStatus();
  const [stalled, setStalled] = useState(false);

  useEffect(() => {
    if (!busy) {
      setStalled(false);
      return;
    }
    const id = window.setTimeout(() => setStalled(true), STALL_MS);
    return () => window.clearTimeout(id);
  }, [busy]);

  return (
    <>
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
      {stalled && (
        <span className="submit-stalled" role="status">
          Tardando más de lo normal; es posible que ya se haya aplicado.
          <button type="button" className="link-btn" onClick={() => window.location.reload()}>
            Recargar
          </button>
        </span>
      )}
    </>
  );
}
