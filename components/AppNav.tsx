"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { accionHref, parseAccion, type Accion } from "@/lib/acciones";
import { load, QUEUE_EVENT, QUEUE_KEY } from "@/lib/offline-queue";
import { BrandLogo } from "./BrandLogo";
import {
  IconAdmin, IconCosts, IconFeed, IconHarvest, IconHistory, IconHome, IconJournal, IconLedger, IconMoney, IconMore, IconPlus, IconPonds, IconSample, IconSeed, IconSettings, IconTeam, IconWarehouse, IconWater,
} from "./icons";
import { ThemeToggle } from "./ThemeToggle";

type Props = {
  appName: string;
  /** Nombre de la empresa, o el selector de empresas si pertenece a varias. */
  company: React.ReactNode;
  isAdmin: boolean;
  isOwner: boolean;
  /** Formulario de "Salir" (acción del servidor). */
  signOut: React.ReactNode;
  /** Piscinas sin registro de hoy (alimento, agua) o de la semana (muestreos). */
  pendingByAction?: Partial<Record<Accion, number>> | null;
};

type Item = { key: string; href: string; label: string; icon: React.ReactNode; count?: number; prefetch?: boolean };
type Group = { label: string; items: Item[] };

/**
 * Menú por acción. En computadora: barra lateral con Registrar, Seguimiento y Administración.
 * En el celular: barra fija abajo con Tablero, Registrar (abre las acciones), Piscinas y Más.
 */
export function AppNav({ company, isAdmin, isOwner, signOut, pendingByAction }: Props) {
  const path = usePathname();
  const search = useSearchParams();
  const [sheet, setSheet] = useState<"registrar" | "mas" | null>(null);
  const [unsent, setUnsent] = useState(0);

  // Registros guardados en el teléfono que aún no se enviaron.
  useEffect(() => {
    const read = () => setUnsent(load<unknown[]>(QUEUE_KEY, []).length);
    read();
    window.addEventListener(QUEUE_EVENT, read);
    window.addEventListener("storage", read);
    return () => { window.removeEventListener(QUEUE_EVENT, read); window.removeEventListener("storage", read); };
  }, []);
  useEffect(() => setSheet(null), [path, search]);

  const pend = (a: Accion) => pendingByAction?.[a] || undefined;
  const registrar: Item[] = [
    { key: "alimento", href: accionHref("alimento"), label: "Alimento", icon: <IconFeed />, count: pend("alimento"), prefetch: false },
    { key: "muestreos", href: accionHref("muestreos"), label: "Muestreos", icon: <IconSample />, count: pend("muestreos"), prefetch: false },
    { key: "agua", href: accionHref("agua"), label: "Agua", icon: <IconWater />, count: pend("agua"), prefetch: false },
    { key: "bodega", href: "/bodega", label: "Descargo de bodega", icon: <IconWarehouse /> },
    ...(isAdmin ? [
      { key: "cosechas", href: accionHref("cosechas"), label: "Cosechas", icon: <IconHarvest />, prefetch: false },
      { key: "siembras", href: "/piscinas/siembra", label: "Siembras", icon: <IconSeed /> },
      { key: "costos-reg", href: "/costos/registros", label: "Costos", icon: <IconMoney /> },
    ] : []),
  ];
  const groups: Group[] = [
    { label: "Registrar", items: registrar },
    { label: "Seguimiento", items: [
      { key: "inicio", href: "/", label: "Tablero", icon: <IconHome /> },
      { key: "piscinas", href: "/piscinas", label: "Piscinas", icon: <IconPonds /> },
      { key: "historial", href: "/historial", label: "Historial", icon: <IconHistory /> },
    ] },
    ...(isAdmin || isOwner ? [{ label: "Administración", items: [
      ...(isAdmin ? [
        { key: "centros", href: "/costos", label: "Centros de costo", icon: <IconCosts /> },
        { key: "cuentas", href: "/cuentas-contables", label: "Cuentas contables", icon: <IconLedger /> },
        { key: "diarios", href: "/diarios", label: "Diarios contables", icon: <IconJournal /> },
        { key: "equipo", href: "/equipo", label: "Equipo", icon: <IconTeam /> },
        { key: "ajustes", href: "/ajustes", label: "Ajustes", icon: <IconSettings /> },
      ] : []),
      ...(isOwner ? [{ key: "admin", href: "/admin", label: "Administración", icon: <IconAdmin /> }] : []),
    ] }] : []),
  ];

  const accion = path === "/registrar" ? parseAccion(search.get("accion")) : null;
  const active = (key: string): boolean => {
    switch (key) {
      case "alimento": case "muestreos": case "agua": case "cosechas": return accion === key;
      case "siembras": return path === "/piscinas/siembra";
      case "costos-reg": return path.startsWith("/costos/registros");
      case "centros": return path.startsWith("/costos") && !path.startsWith("/costos/registros");
      case "inicio": return path === "/";
      case "piscinas": return (path.startsWith("/piscinas") && path !== "/piscinas/siembra") || path.startsWith("/ciclos");
      default: return path.startsWith(`/${key}`);
    }
  };
  const extra = (it: Item) => (
    <>
      {it.count ? <span className="side-count" aria-label={`${it.count} piscinas sin registro`}>{it.count}</span> : null}
      {it.key === "alimento" && unsent > 0 ? <span className="badge" aria-label={`${unsent} pendientes de enviar`}>{unsent}</span> : null}
    </>
  );
  const link = (it: Item, cls: string) => (
    <Link key={it.key} href={it.href} prefetch={it.prefetch} className={cls} aria-current={active(it.key) ? "page" : undefined}>
      <span className="nav-icon">{it.icon}</span>
      <span className="nav-label">{it.label}</span>
      {extra(it)}
    </Link>
  );
  const registrarOn = registrar.some((it) => active(it.key));
  const moreItems = [...groups[1].items.filter((it) => it.key === "historial"), ...groups.slice(2).flatMap((g) => g.items)];
  const moreOn = moreItems.some((it) => active(it.key));

  return (
    <>
      <aside className="sidebar" aria-label="Menú">
        <Link href="/" className="brand" title="Ir al tablero"><BrandLogo size="md" /></Link>
        <div className="side-company">{company}</div>
        <nav className="side-nav" aria-label="Menú principal">
          {groups.map((g) => (
            <div key={g.label} className="side-group">
              <p className="side-group-label">{g.label}</p>
              {g.items.map((it) => link(it, "side-link"))}
            </div>
          ))}
        </nav>
        <div className="side-foot"><ThemeToggle />{signOut}</div>
      </aside>

      <header className="top">
        <Link href="/" className="brand" title="Ir al tablero"><BrandLogo size="sm" slogan={false} /></Link>
        <div className="company">{company}</div>
        <ThemeToggle />
      </header>

      {sheet && <div className="sheet-backdrop" onClick={() => setSheet(null)} />}
      {sheet === "registrar" && (
        <div className="sheet sheet-actions" id="menu-registrar" role="dialog" aria-label="Qué registrar">
          {registrar.map((it) => link(it, "sheet-link"))}
        </div>
      )}
      {sheet === "mas" && (
        <div className="sheet" id="menu-mas" role="dialog" aria-label="Más opciones">
          {moreItems.map((it) => link(it, "sheet-link"))}
          <div className="sheet-footer">{signOut}</div>
        </div>
      )}

      <nav className="nav-bottom" aria-label="Menú principal">
        <Link href="/" className="tab" aria-current={active("inicio") ? "page" : undefined}><span className="nav-icon"><IconHome /></span><span>Tablero</span></Link>
        <button type="button" className="tab" aria-expanded={sheet === "registrar"} aria-controls="menu-registrar" aria-current={registrarOn ? "page" : undefined}
          onClick={() => setSheet((s) => (s === "registrar" ? null : "registrar"))}>
          <span className="nav-icon"><IconPlus />{unsent > 0 && <span className="badge" aria-label={`${unsent} pendientes de enviar`}>{unsent}</span>}</span>
          <span>Registrar</span>
        </button>
        <Link href="/piscinas" className="tab" aria-current={active("piscinas") ? "page" : undefined}><span className="nav-icon"><IconPonds /></span><span>Piscinas</span></Link>
        <button type="button" className="tab" aria-expanded={sheet === "mas"} aria-controls="menu-mas" aria-current={moreOn ? "page" : undefined}
          onClick={() => setSheet((s) => (s === "mas" ? null : "mas"))}>
          <span className="nav-icon"><IconMore /></span><span>Más</span>
        </button>
      </nav>
    </>
  );
}
