import Link from "next/link";

type Tab = "descargos" | "stock" | "kardex" | "ajustes";

/** Pestañas de Bodega. Ajustes solo para la administración. */
export function BodegaTabs({ active, isAdmin }: { active: Tab; isAdmin: boolean }) {
  const tabs: [Tab, string, string][] = [
    ["descargos", "/bodega", "Descargos"],
    ["stock", "/bodega/stock", "Stock"],
    ["kardex", "/bodega/kardex", "Kardex"],
    ...(isAdmin ? [["ajustes", "/bodega/ajustes", "Ajustes"] as [Tab, string, string]] : []),
  ];
  return (
    <nav className="page-tabs" aria-label="Secciones de bodega">
      {tabs.map(([k, href, label]) => <Link key={k} href={href} aria-current={k === active ? "page" : undefined}>{label}</Link>)}
    </nav>
  );
}
