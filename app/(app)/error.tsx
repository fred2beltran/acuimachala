"use client";
import { useEffect } from "react";
import Link from "next/link";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[AppError]", error);
  }, [error]);

  return (
    <section className="page">
      <div className="card stack">
        <h1>No se pudo cargar esta pantalla</h1>
        <p className="muted">
          Ocurrió un problema inesperado al consultar o mostrar los datos. Tus registros guardados siguen intactos.
        </p>
        {error.digest && (
          <p className="muted small">
            Referencia técnica: <code>{error.digest}</code>
          </p>
        )}
        <div className="row">
          <button type="button" onClick={reset}>
            Reintentar
          </button>
          <Link href="/" className="btn secondary">
            Volver al inicio
          </Link>
        </div>
      </div>
    </section>
  );
}
