/** Mensajes de resultado que llegan en la dirección (?ok= / ?error=) después de guardar. */
export function Flash({ ok, error }: { ok?: string; error?: string }) {
  if (!ok && !error) return null;
  return error ? (
    <p className="flash flash-error" role="alert">{error}</p>
  ) : (
    <p className="flash flash-ok" role="status">✓ {ok}</p>
  );
}
