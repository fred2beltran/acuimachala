// Se muestra al instante al cambiar de pantalla mientras el servidor la prepara,
// en vez de dejar la anterior congelada sin aviso. Esqueleto con la forma de la pantalla
// (título, tiles y tabla) para que el cambio se sienta inmediato.
export default function Loading() {
  return (
    <div className="skeleton-page" role="status" aria-live="polite">
      <span className="sr-only">Cargando…</span>
      <div className="sk sk-title" aria-hidden="true" />
      <div className="sk-tiles" aria-hidden="true">
        <div className="sk sk-tile" /><div className="sk sk-tile" /><div className="sk sk-tile" /><div className="sk sk-tile" />
      </div>
      <div className="sk sk-table" aria-hidden="true" />
    </div>
  );
}
