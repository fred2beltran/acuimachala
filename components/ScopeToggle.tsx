import Link from "next/link";
import type { ReportScope } from "@/lib/doc-ref";

type Props = {
  /** Ruta base del reporte (ej. "/produccion", "/costos", "/costos/cuadre", "/"). */
  basePath: string;
  /** Parámetros de búsqueda actuales a preservar (excluyendo `ambito`). */
  params?: Record<string, string | undefined>;
  scope: ReportScope;
  activeCode: string;
  allCodes: string[];
};

function hrefWith(basePath: string, params: Record<string, string | undefined>, ambito: "activo" | "todos"): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (k !== "ambito" && v != null && v !== "") sp.set(k, v);
  }
  if (ambito === "todos") sp.set("ambito", "todos");
  const qs = sp.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

/**
 * Selector de ámbito para reportes gerenciales:
 *   - Conexión activa (AZ o PL)
 *   - Consolidado (AZ + PL · solo lectura)
 * Solo se renderiza cuando la empresa tiene más de una conexión.
 */
export function ScopeToggle({ basePath, params = {}, scope, activeCode, allCodes }: Props) {
  if (allCodes.length <= 1) return null;
  const joined = allCodes.join(" + ");
  return (
    <div className="scope-toggle" role="group" aria-label="Ámbito del reporte">
      <Link
        href={hrefWith(basePath, params, "activo")}
        className={`scope-toggle-opt${scope === "active" ? " is-active" : ""}`}
        aria-current={scope === "active" ? "page" : undefined}
      >
        Solo {activeCode}
      </Link>
      <Link
        href={hrefWith(basePath, params, "todos")}
        className={`scope-toggle-opt${scope === "all" ? " is-active is-consolidated" : ""}`}
        aria-current={scope === "all" ? "page" : undefined}
      >
        Consolidado ({joined})
      </Link>
    </div>
  );
}
