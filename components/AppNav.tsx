"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { accionHref, parseAccion, type Accion } from "@/lib/acciones";
import { load, QUEUE_EVENT, QUEUE_KEY } from "@/lib/offline-queue";
import { BrandLogo } from "./BrandLogo";
import {
  IconAdmin, IconCosts, IconFarm, IconFeed, IconHarvest, IconHistory, IconHome, IconMore, IconPlus, IconPonds, IconProduction, IconRun, IconSample, IconSeed, IconSettings, IconTeam, IconTransfer, IconWarehouse, IconWater,
} from "./icons";
import { ThemeToggle } from "./ThemeToggle";
import { versionLabel } from "@/lib/version";
import type { ErpTone } from "@/lib/conexiones";

type Props = {
  appName: string;
  /** Nombre de la empresa, o el selector de empresas si pertenece a varias. */
  company: React.ReactNode;
  isAdmin: boolean;
  isOwner: boolean;
  /** Formulario de "Salir" (acción del servidor). */
  signOut: React.ReactNode;
  /** Quién tiene la sesión: usuario del ERP y nombre (o correo). */
  person?: { erpUser: string | null; name: string };
  /** Piscinas sin registro de hoy (alimento, agua) o de la semana (muestreos). */
  pendingByAction?: Partial<Record<Accion, number>> | null;
  /** Tono de color de la conexión ERP activa (primary = #0366B4, alt = #F2F0EF). */
  erpTone?: ErpTone;
};

type Item = { key: string; href: string; label: string; icon: React.ReactNode; count?: number; prefetch?: boolean };
type Group = { label: string; items: Item[] };

/**
 * Menú en tres bloques. En computadora: barra lateral con Hoy, Piscinas y Administración.
 * En el celular: barra fija abajo con Inicio, Registrar (abre lo del día), Piscinas y Más.
 */
export function AppNav({ company, isAdmin, isOwner, signOut, pendingByAction, person, erpTone }: Props) {
  const logoTone = erpTone === "alt" ? "light" : "dark";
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
  // Lo del día a día, en el orden en que se hace en el campo. Es lo mismo que abre «Registrar» en el celular.
  const registrar: Item[] = [
    { key: "alimento", href: accionHref("alimento"), label: "Alimento", icon: <IconFeed />, count: pend("alimento"), prefetch: false },
    { key: "agua", href: accionHref("agua"), label: "Agua", icon: <IconWater />, count: pend("agua"), prefetch: false },
    { key: "muestreos", href: accionHref("muestreos"), label: "Muestreos", icon: <IconSample />, count: pend("muestreos"), prefetch: false },
    { key: "bodega", href: "/bodega", label: "Bodega", icon: <IconWarehouse /> },
    ...(isAdmin ? [
      { key: "siembras", href: "/piscinas/siembra", label: "Sembrar", icon: <IconSeed /> },
      { key: "transferencias", href: "/transferencias", label: "Transferir", icon: <IconTransfer /> },
      { key: "cosechas", href: accionHref("cosechas"), label: "Cosechar", icon: <IconHarvest />, prefetch: false },
    ] : []),
  ];
  // Tres bloques: lo de hoy, las piscinas y su ciclo, y la administración (costos y contabilidad
  // van solos, detrás, con lo que se registra).
  const groups: Group[] = [
    { label: "Hoy", items: [
      { key: "inicio", href: "/", label: "Inicio", icon: <IconHome /> },
      ...registrar.filter((it) => !["siembras", "transferencias", "cosechas"].includes(it.key)),
    ] },
    { label: "Piscinas", items: [
      ...(isAdmin ? [{ key: "camaroneras", href: "/camaroneras", label: "Camaroneras", icon: <IconFarm /> }] : []),
      { key: "piscinas", href: "/piscinas", label: "Piscinas", icon: <IconPonds /> },
      // Orden del ciclo: la corrida empieza con la preparación, luego se siembra y se cosecha.
      { key: "corridas", href: "/corridas", label: "Corridas", icon: <IconRun /> },
      ...registrar.filter((it) => ["siembras", "transferencias", "cosechas"].includes(it.key)),
      // Lo producido y los índices de control, por camaronera y piscina.
      { key: "produccion", href: "/produccion", label: "Producción", icon: <IconProduction /> },
      { key: "historial", href: "/historial", label: "Historial", icon: <IconHistory /> },
    ] },
    ...(isAdmin || isOwner ? [{ label: "Administración", items: [
      ...(isAdmin ? [
        { key: "costos", href: "/costos", label: "Costos y contabilidad", icon: <IconCosts /> },
        { key: "equipo", href: "/equipo", label: "Equipo", icon: <IconTeam /> },
        { key: "ajustes-erp", href: "/ajustes/erp", label: "Configuración ERP", icon: <IconSettings /> },
        { key: "ajustes", href: "/ajustes", label: "Ajustes", icon: <IconSettings /> },
      ] : []),
      ...(isOwner ? [{ key: "admin", href: "/admin", label: "Plataforma", icon: <IconAdmin /> }] : []),
    ] }] : []),
  ];

  const accion = path === "/registrar" ? parseAccion(search.get("accion")) : null;
  const active = (key: string): boolean => {
    switch (key) {
      case "alimento": return path.startsWith("/bodega/descargo");
      case "bodega": return path.startsWith("/bodega") && !path.startsWith("/bodega/descargo");
      case "muestreos": case "agua": case "cosechas": return accion === key;
      case "siembras": return path === "/piscinas/siembra";
      // Costos, cuentas contables y diarios son una sola sección.
      case "costos": return path.startsWith("/costos") || path.startsWith("/cuentas-contables") || path.startsWith("/diarios");
      case "inicio": return path === "/";
      case "piscinas": return path.startsWith("/piscinas") && path !== "/piscinas/siembra";
      case "corridas": return path.startsWith("/corridas") || path.startsWith("/ciclos");
      case "ajustes-erp": return path.startsWith("/ajustes/erp");
      case "ajustes": return path === "/ajustes";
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
  const moreItems = [...groups[1].items.filter((it) => it.key === "camaroneras" || it.key === "corridas" || it.key === "produccion" || it.key === "historial"), ...groups.slice(2).flatMap((g) => g.items)];
  const moreOn = moreItems.some((it) => active(it.key));

  return (
    <>
      <aside className="sidebar" aria-label="Menú">
        <Link href="/" className="brand" title="Ir al inicio"><BrandLogo size="md" tone={logoTone} /></Link>
        <div className="side-company">{company}</div>
        {person && (
          <p className="side-user" title="Usuario con la sesión abierta">
            {person.erpUser && <span className="erp-user">{person.erpUser}</span>}
            <span className="side-user-name">{person.name}</span>
          </p>
        )}
        <nav className="side-nav" aria-label="Menú principal">
          {groups.map((g) => (
            <div key={g.label} className="side-group">
              <p className="side-group-label">{g.label}</p>
              {g.items.map((it) => link(it, "side-link"))}
            </div>
          ))}
        </nav>
        <div className="side-foot"><ThemeToggle />{signOut}</div>
        <p className="muted small" title="Versión de la app">{versionLabel()}</p>
      </aside>

      <header className="top">
        <Link href="/" className="brand" title="Ir al inicio"><BrandLogo size="sm" tone={logoTone} slogan={false} /></Link>
        <div className="company">{company}</div>
        {person && <span className="top-user erp-user" title={`${person.name}${person.erpUser ? ` · usuario ERP ${person.erpUser}` : ""}`}>{person.erpUser ?? person.name}</span>}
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
          <div className="sheet-footer">{signOut}<p className="muted small">Versión {versionLabel()}</p></div>
        </div>
      )}

      <nav className="nav-bottom" aria-label="Menú principal">
        <Link href="/" className="tab" aria-current={active("inicio") ? "page" : undefined}><span className="nav-icon"><IconHome /></span><span>Inicio</span></Link>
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
