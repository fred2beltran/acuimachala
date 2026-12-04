import Link from "next/link";

type Tab = "descargos" | "stock";

/** Pestañas de Bodega. Los ajustes del descargo están en Ajustes › Descargo de bodega. */
export function BodegaTabs({ active }: { active: Tab; isAdmin?: boolean }) {
  const tabs: [Tab, string, string][] = [
    ["descargos", "/bodega", "Descargos"],
    ["stock", "/bodega/stock", "Stock"],
  ];
  return (
    <nav className="page-tabs" aria-label="Secciones de bodega">
      {tabs.map(([k, href, label]) => <Link key={k} href={href} aria-current={k === active ? "page" : undefined}>{label}</Link>)}
    </nav>
  );
}
