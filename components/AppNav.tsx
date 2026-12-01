"use client";
import Image from "next/image";
import Link from "next/link";
import logo from "@/assets/zoraaqua-logo.png";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { load, QUEUE_EVENT, QUEUE_KEY } from "@/lib/offline-queue";
import { IconAdmin, IconField, IconHome, IconMore, IconPlan, IconPonds, IconSettings, IconTeam } from "./icons";

type Props = {
  appName: string;
  /** Nombre de la empresa, o el selector de empresas si pertenece a varias. */
  company: React.ReactNode;
  isAdmin: boolean;
  isOwner: boolean;
  /** Formulario de "Salir" (acción del servidor). */
  signOut: React.ReactNode;
};

type Item = { href: string; label: string; icon: React.ReactNode; prefetch?: boolean };

/**
 * Menú de la app. En computadora: barra superior. En el celular: barra fija abajo con
 * Inicio, Piscinas, Campo y "Más" (el resto de opciones y Salir).
 */
export function AppNav({ appName, company, isAdmin, isOwner, signOut }: Props) {
  const path = usePathname();
  const [moreOpen, setMoreOpen] = useState(false);
  const [pending, setPending] = useState(0);

  // Registros de campo guardados en el teléfono que aún no se enviaron.
  useEffect(() => {
    const read = () => setPending(load<unknown[]>(QUEUE_KEY, []).length);
    read();
    window.addEventListener(QUEUE_EVENT, read);
    window.addEventListener("storage", read);
    return () => { window.removeEventListener(QUEUE_EVENT, read); window.removeEventListener("storage", read); };
  }, []);
  useEffect(() => setMoreOpen(false), [path]);

  const main: Item[] = [
    { href: "/", label: "Inicio", icon: <IconHome /> },
    { href: "/piscinas", label: "Piscinas", icon: <IconPonds /> },
    { href: "/campo", label: "Campo", icon: <IconField />, prefetch: false },
  ];
  const extra: Item[] = [
    ...(isAdmin ? [
      { href: "/equipo", label: "Equipo", icon: <IconTeam /> },
      { href: "/ajustes", label: "Ajustes", icon: <IconSettings /> },
      { href: "/plan", label: "Mi plan", icon: <IconPlan /> },
    ] : []),
    ...(isOwner ? [{ href: "/admin", label: "Administración", icon: <IconAdmin /> }] : []),
  ];
  const active = (href: string) =>
    href === "/" ? path === "/" : path.startsWith(href) || (href === "/piscinas" && path.startsWith("/ciclos"));
  const badge = (href: string) =>
    href === "/campo" && pending > 0 ? <span className="badge" aria-label={`${pending} pendientes de enviar`}>{pending}</span> : null;
  const link = (it: Item, cls: string) => (
    <Link key={it.href} href={it.href} prefetch={it.prefetch} className={cls} aria-current={active(it.href) ? "page" : undefined}>
      <span className="nav-icon">{it.icon}{badge(it.href)}</span>
      <span>{it.label}</span>
    </Link>
  );
  const moreActive = extra.some((it) => active(it.href));

  return (
    <>
      <header className="top">
        <Link href="/" className="brand" title="Ir al inicio">
          {/* Logo con eslogan (fondo transparente). Sin optimizar: se sirve desde /_next/static y queda guardado para usar sin señal. */}
          <Image src={logo} alt={`${appName}: control total, dentro y fuera de la piscina`} className="brand-logo" priority unoptimized sizes="200px" />
        </Link>
        <div className="company">{company}</div>
        <nav className="nav-desktop" aria-label="Menú principal">
          {[...main, ...extra].map((it) => link(it, "nav-link"))}
        </nav>
        <div className="nav-desktop">{signOut}</div>
      </header>

      {moreOpen && <div className="sheet-backdrop" onClick={() => setMoreOpen(false)} />}
      {moreOpen && (
        <div className="sheet" id="menu-mas" role="dialog" aria-label="Más opciones">
          {extra.map((it) => link(it, "sheet-link"))}
          <div className="sheet-footer">{signOut}</div>
        </div>
      )}

      <nav className="nav-bottom" aria-label="Menú principal">
        {main.map((it) => link(it, "tab"))}
        <button
          type="button"
          className="tab"
          aria-expanded={moreOpen}
          aria-controls="menu-mas"
          aria-current={moreActive ? "page" : undefined}
          onClick={() => setMoreOpen((o) => !o)}
        >
          <span className="nav-icon"><IconMore /></span>
          <span>Más</span>
        </button>
      </nav>
    </>
  );
}
