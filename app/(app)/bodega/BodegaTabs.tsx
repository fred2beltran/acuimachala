import Link from "next/link";

type Tab = "descargos" | "stock" | "erp";

/** Pestañas de Bodega. Los ajustes del descargo están en Ajustes › Descargo de bodega. */
export function BodegaTabs({ active, isAdmin }: { active: Tab; isAdmin?: boolean }) {
  const tabs: [Tab, string, string][] = [
    ["descargos", "/bodega", "Descargos"],
    ["stock", "/bodega/stock", "Stock"],
    // Egresos grabados en el ERP (descargos y siembras): solo administración (migración 0042).
    ...(isAdmin ? [["erp", "/bodega/erp", "En el ERP"] as [Tab, string, string]] : []),
  ];
  return (
    <nav className="page-tabs" aria-label="Secciones de bodega">
      {tabs.map(([k, href, label]) => <Link key={k} href={href} aria-current={k === active ? "page" : undefined}>{label}</Link>)}
    </nav>
  );
}
