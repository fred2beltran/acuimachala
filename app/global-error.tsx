"use client";
import { useEffect } from "react";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[GlobalError]", error);
  }, [error]);

  return (
    <html lang="es">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "grid",
          placeItems: "center",
          padding: "24px",
          fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
          background: "#0B1622",
          color: "#E8F0F8",
        }}
      >
        <main
          style={{
            maxWidth: "460px",
            width: "100%",
            background: "#122234",
            border: "1px solid rgba(255,255,255,0.12)",
            borderRadius: "12px",
            padding: "24px",
          }}
        >
          <h1 style={{ margin: "0 0 8px", fontSize: "1.25rem" }}>Ocurrió un error inesperado</h1>
          <p style={{ margin: "0 0 16px", color: "#A9BDD2", lineHeight: 1.5 }}>
            No fue posible completar la carga de la aplicación. Puedes intentar de nuevo o recargar la página.
          </p>
          {error.digest && (
            <p style={{ margin: "0 0 16px", fontSize: "0.82rem", color: "#8EA5BC" }}>
              Referencia técnica: <code>{error.digest}</code>
            </p>
          )}
          <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
            <button
              type="button"
              onClick={reset}
              style={{
                padding: "9px 16px",
                borderRadius: "8px",
                border: 0,
                background: "#7AB8E8",
                color: "#091826",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Reintentar
            </button>
            <button
              type="button"
              onClick={() => window.location.assign("/")}
              style={{
                padding: "9px 16px",
                borderRadius: "8px",
                border: "1px solid rgba(255,255,255,0.2)",
                background: "transparent",
                color: "#E8F0F8",
                fontWeight: 500,
                cursor: "pointer",
              }}
            >
              Ir al inicio
            </button>
          </div>
        </main>
      </body>
    </html>
  );
}
