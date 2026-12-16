import { erpConnectionTone, type ErpTone } from "@/lib/conexiones";

export type ConnectionBadgeProps = {
  code?: string | null;
  name?: string | null;
  tone?: ErpTone | "all";
  /** Lista de conexiones para derivar el tono si no se pasó explícito. */
  connections?: { id: string; code?: string | null; is_default?: boolean | null }[];
  connectionId?: string | null;
  /** Muestra también el nombre o descripción corta junto al código. */
  showName?: boolean;
  size?: "sm" | "md";
};

function toneFromCode(code: string | null | undefined): ErpTone {
  const c = (code ?? "").trim().toUpperCase();
  if (c === "AZ" || c === "A" || c === "ERP1") return "primary";
  if (c === "PL" || c === "B" || c === "ERP2") return "alt";
  if (c) return "extra";
  return "none";
}

/**
 * Insignia visual consistente para identificar la conexión ERP (AZ azul zafiro / PL blanco roto / Consolidado)
 * en tablas, encabezados, tarjetas y comprobantes impresos.
 */
export function ConnectionBadge({
  code,
  name,
  tone,
  connections,
  connectionId,
  showName = false,
  size = "sm",
}: ConnectionBadgeProps) {
  const resolvedCode = (code ?? "").trim().toUpperCase() || (tone === "all" ? "AZ + PL" : "ERP");
  const normalized = connections?.map((c) => ({ id: c.id, code: c.code ?? undefined, is_default: c.is_default ?? undefined }));
  const resolvedTone =
    tone ??
    (normalized && connectionId ? erpConnectionTone(normalized, connectionId) : toneFromCode(code));

  return (
    <span
      className={`conn-badge conn-badge--${resolvedTone} conn-badge--${size}`}
      title={name ? `Conexión ERP: ${resolvedCode} · ${name}` : `Conexión ERP: ${resolvedCode}`}
    >
      <span className="conn-badge-dot" aria-hidden="true" />
      <span className="conn-badge-code">{resolvedCode}</span>
      {showName && name && name.toUpperCase() !== resolvedCode && (
        <span className="conn-badge-name">{name}</span>
      )}
    </span>
  );
}
