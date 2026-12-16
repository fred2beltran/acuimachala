import type { ReactNode } from "react";
import Link from "next/link";
import { periodLabel, recentPeriods } from "@/lib/costos";
import type { PeriodStatus } from "@/lib/costos-data";

const TABS = [
  { href: "/costos", label: "Centros y libro" },
  { href: "/costos/prorrateo", label: "Prorrateo" },
  { href: "/costos/valor-razonable", label: "Valor razonable" },
  { href: "/costos/contabilidad", label: "Cierre y ERP" },
  { href: "/costos/cuadre", label: "Cuadre de producción" },
  { href: "/cuentas-contables", label: "Cuentas contables" },
  { href: "/diarios", label: "Diarios" },
  { href: "/centros-erp", label: "Centros en el ERP" },
] as const;
type TabHref = (typeof TABS)[number]["href"];

export const STATUS_LABEL: Record<PeriodStatus, { text: string; cls: string }> = {
  abierto: { text: "Abierto", cls: "verde" },
  cerrado: { text: "Cerrado", cls: "amarillo" },
  exportado: { text: "Contabilizado", cls: "neutral" },
};

/** Cabecera común de Costos: título, período elegido con su estado y pestañas. */
export function CostosHead({ active, title, sub, period, status, today, badge, extra, ambito }: {
  active: TabHref;
  title: string;
  sub: string;
  period: string;
  status: PeriodStatus;
  today: string;
  badge?: ReactNode;
  extra?: ReactNode;
  ambito?: string;
}) {
  const periods = recentPeriods(today, 24);
  if (!periods.includes(period)) periods.push(period);
  const st = STATUS_LABEL[status];
  return (
    <>
      <header className="page-head">
        <div>
          <h1>{title}{badge ? <> {badge}</> : null}</h1>
          <p className="page-sub">{sub}</p>
        </div>
        <div className="page-actions" style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "center" }}>
          {extra}
          <form className="period-pick" action={active} method="get">
            {ambito === "todos" && <input type="hidden" name="ambito" value="todos" />}
            <label className="sr-only" htmlFor="periodo">Período</label>
            <select id="periodo" name="periodo" defaultValue={period.slice(0, 7)}>
              {periods.map((p) => <option key={p} value={p.slice(0, 7)}>{periodLabel(p)}</option>)}
            </select>
            <button className="secondary small">Ver</button>
            <span className={`status ${st.cls}`}>{st.text}</span>
          </form>
        </div>
      </header>
      <CostosTabs active={active} period={period} />
    </>
  );
}

/**
 * Pestañas de Administración › Costos y contabilidad. Todo esto corre detrás del trabajo diario:
 * se alimenta solo de siembras, descargos de bodega y cosechas.
 */
export function CostosTabs({ active, period }: { active: TabHref; period?: string }) {
  return (
    <nav className="chips costos-tabs" aria-label="Secciones de costos y contabilidad">
      {TABS.map((t) => (
        <Link key={t.href} href={period && t.href.startsWith("/costos") ? `${t.href}?periodo=${period.slice(0, 7)}` : t.href} aria-current={t.href === active ? "true" : undefined}>{t.label}</Link>
      ))}
    </nav>
  );
}

/** Aviso cuando la base aún no tiene la migración 0007. */
export function MissingMigration() {
  return (
    <section className="panel empty">
      <h2>Falta activar el control de costos</h2>
      <p className="muted">
        Un administrador del sistema debe ejecutar en el editor SQL de Supabase, en orden, las migraciones <code>0007_costos.sql</code>, <code>0008_fases_codigos_erp.sql</code> y <code>0009_estructura_5_niveles.sql</code> (carpeta <code>supabase/migrations</code>).
        No borran datos: arman el árbol Empresa › Camaronera › Piscina › Corrida › Etapa y copian al libro la alimentación, los gastos y el costo de larva ya registrados.
      </p>
    </section>
  );
}
