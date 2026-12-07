/**
 * Estructura de la empresa, la misma de los centros de costo (migración 0033), para que el usuario la reconozca
 * en cada pantalla: Empresa › Camaronera › Piscina › Corrida › Etapa. En pantalla van nombres; los códigos
 * (1.80.002.2612.30) quedan en los detalles para administración.
 */
export const NIVELES = ["Empresa", "Camaronera", "Piscina", "Corrida", "Etapa"] as const;

/** «Corrida 07-12-2026», como el nombre del centro de costo (fecha de inicio). */
export function corridaLabel(start: string | null | undefined): string {
  if (!start) return "Corrida";
  const [y, m, d] = start.slice(0, 10).split("-");
  return `Corrida ${d}-${m}-${y}`;
}

export type Etapa = { code: "10" | "30" | "40" | "50"; label: string };

/** Etapa en curso de la corrida: sin sembrar, Preparación; sembrada, Engorde; con cosecha, Cosecha; cerrada, Cierre de corrida. */
export function etapaActual(c: { sown: boolean; harvested?: boolean; closed?: boolean }): Etapa {
  if (c.closed) return { code: "50", label: "Cierre de corrida" };
  if (!c.sown) return { code: "10", label: "Preparación" };
  if (c.harvested) return { code: "40", label: "Cosecha" };
  return { code: "30", label: "Engorde" };
}

/** Nombre de la camaronera para mostrar: su nombre, o «Camaronera NN» si no tiene. */
export function camaroneraLabel(f: { code?: string | null; name?: string | null } | null | undefined): string | null {
  if (!f) return null;
  return f.name?.trim() || (f.code ? `Camaronera ${f.code}` : null);
}
