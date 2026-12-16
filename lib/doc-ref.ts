/**
 * Formato estándar de referencias documentales segregadas por conexión ERP (Fase 4).
 *
 * Reglas cerradas:
 *  - Históricos ya emitidos en AZ (`doc_prefix` vacío/nulo): mantienen su referencia exacta (`DA-000001`).
 *  - Nuevos documentos en AZ o PL (`doc_prefix = "AZ"` / `"PL"`): prefijo + guion (`PL-DA-000001`, `AZ-DA-000047`).
 *  - Muestreos y Agua (sin aislamiento): secuencial único global sin prefijo (`MUE-000001`, `AGU-000001`).
 */
export function formatDocRef(
  prefix: string | null | undefined,
  kindCode: string,
  docNumber: number | null | undefined,
): string {
  const n = String(docNumber ?? 0).padStart(6, "0");
  const cleanPrefix = (prefix ?? "").trim().toUpperCase();
  if (!cleanPrefix) return `${kindCode}-${n}`;
  return `${cleanPrefix}-${kindCode}-${n}`;
}

/** Atajo para descargos de bodega (`DA-000001` o `PL-DA-000001`). */
export function formatIssueRef(docNumber: number | null | undefined, docPrefix?: string | null): string {
  return formatDocRef(docPrefix, "DA", docNumber);
}

/** Atajo para cosechas (`COS-000001` o `PL-COS-000001`). */
export function formatHarvestRef(docNumber: number | null | undefined, docPrefix?: string | null): string {
  return formatDocRef(docPrefix, "COS", docNumber);
}

/** Ámbito de visualización en reportes gerenciales: conexión activa o consolidado (AZ + PL, solo lectura). */
export type ReportScope = "active" | "all";

export type ReportScopeInfo = {
  scope: ReportScope;
  /** `null` en modo consolidado (AZ + PL); UUID de la conexión activa en modo segregado. */
  filterConnId: string | null;
  isConsolidated: boolean;
  /** Etiqueta legible para encabezados y exportaciones Excel. */
  label: string;
  /** Código corto para nombres de archivo (`az`, `pl`, `consolidado`). */
  fileTag: string;
};

export function resolveReportScope(
  rawScope: string | null | undefined,
  activeConnectionId: string | null,
  activeConnectionCode: string | null,
  connectionsCount: number,
  allCodes?: string[],
): ReportScopeInfo {
  const wantAll = (rawScope === "todos" || rawScope === "all") && connectionsCount > 1;
  if (wantAll) {
    const joined = allCodes && allCodes.length > 0 ? allCodes.join(" + ") : "AZ + PL";
    return {
      scope: "all",
      filterConnId: null,
      isConsolidated: true,
      label: `Consolidado (${joined})`,
      fileTag: "consolidado",
    };
  }
  const code = (activeConnectionCode ?? "ERP").trim().toUpperCase();
  return {
    scope: "active",
    filterConnId: activeConnectionId,
    isConsolidated: false,
    label: `Conexión ${code}`,
    fileTag: code.toLowerCase().replace(/[^a-z0-9_-]/g, "") || "erp",
  };
}
