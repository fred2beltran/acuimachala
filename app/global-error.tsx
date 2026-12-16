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
          background: "#0A1019",
          color: "#F5F7FA",
        }}
      >
        <main
          style={{
            maxWidth: "460px",
            width: "100%",
            background: "#121B27",
            border: "1px solid #30435C",
            borderRadius: "12px",
            padding: "24px",
          }}
        >
          <h1 style={{ margin: "0 0 8px", fontSize: "1.25rem" }}>Ocurrió un error inesperado</h1>
          <p style={{ margin: "0 0 16px", color: "#F2F0EF", lineHeight: 1.5 }}>
            No fue posible completar la carga de la aplicación. Puedes intentar de nuevo o recargar la página.
          </p>
          {error.digest && (
            <p style={{ margin: "0 0 16px", fontSize: "0.82rem", color: "#B6C3D1" }}>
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
                background: "#63B3F7",
                color: "#061524",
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
                border: "1px solid #4A6280",
                background: "transparent",
                color: "#F5F7FA",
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
