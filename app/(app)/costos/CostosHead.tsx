import Link from "next/link";
import { periodLabel, recentPeriods } from "@/lib/costos";
import type { PeriodStatus } from "@/lib/costos-data";

const TABS = [
  { href: "/costos/registros", label: "Registro de costos" },
  { href: "/costos", label: "Centros y libro" },
  { href: "/costos/prorrateo", label: "Prorrateo" },
  { href: "/costos/contabilidad", label: "Cierre y ERP" },
] as const;

export const STATUS_LABEL: Record<PeriodStatus, { text: string; cls: string }> = {
  abierto: { text: "Abierto", cls: "verde" },
  cerrado: { text: "Cerrado", cls: "amarillo" },
  exportado: { text: "Contabilizado", cls: "neutral" },
};

/** Cabecera común de Costos: título, período elegido con su estado y pestañas. */
export function CostosHead({ active, title, sub, period, status, today }: {
  active: (typeof TABS)[number]["href"];
  title: string;
  sub: string;
  period: string;
  status: PeriodStatus;
  today: string;
}) {
  const periods = recentPeriods(today, 24);
  if (!periods.includes(period)) periods.push(period);
  const st = STATUS_LABEL[status];
  return (
    <>
      <header className="page-head">
        <div>
          <h1>{title}</h1>
          <p className="page-sub">{sub}</p>
        </div>
        <form className="page-actions period-pick" action={active} method="get">
          <label className="sr-only" htmlFor="periodo">Período</label>
          <select id="periodo" name="periodo" defaultValue={period.slice(0, 7)}>
            {periods.map((p) => <option key={p} value={p.slice(0, 7)}>{periodLabel(p)}</option>)}
          </select>
          <button className="secondary small">Ver</button>
          <span className={`status ${st.cls}`}>{st.text}</span>
        </form>
      </header>
      <nav className="chips costos-tabs" aria-label="Secciones de costos">
        {TABS.map((t) => (
          <Link key={t.href} href={`${t.href}?periodo=${period.slice(0, 7)}`} aria-current={t.href === active ? "true" : undefined}>{t.label}</Link>
        ))}
      </nav>
    </>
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
