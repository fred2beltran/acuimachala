// Se muestra al instante al cambiar de pantalla mientras el servidor la prepara,
// en vez de dejar la anterior congelada sin aviso.
export default function Loading() {
  return (
    <p className="muted" role="status" aria-live="polite" style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", padding: "var(--space-6) 0" }}>
      <span className="spinner" aria-hidden="true" /> Cargando…
    </p>
  );
}
