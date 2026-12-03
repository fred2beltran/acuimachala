import Link from "next/link";
import { Drawer } from "@/components/Drawer";
import { Flash } from "@/components/Flash";
import { GrowthChart } from "@/components/GrowthChart";
import { Sparkline } from "@/components/Sparkline";
import { IconFeed, IconField, IconSample, IconWater } from "@/components/icons";
import { accionHref, type Accion } from "@/lib/acciones";
import { todayProgress, vsReference, type GrowthPoint, type Reference, type TodayFlags } from "@/lib/crecimiento";
import { Delta, Metric } from "@/components/Metric";
import { fmt } from "@/lib/data";
import { farmTotals, feedByDay, pctChange } from "@/lib/dashboard";
import { fmtDate, fmtDateTime } from "@/lib/format";
import type { CycleKpis, WaterRanges } from "@/lib/kpis";
import { LIGHT_LABEL, SAMPLING_MAX_DAYS, WATER_MAX_HOURS, type Light, type PondStatus } from "@/lib/pond-status";
import type { Point } from "@/lib/series";

// Vista del Inicio (gerencia): bento de indicadores, alertas, control de piscinas y
// panel lateral de detalle. Solo presenta: los datos llegan calculados desde la página.

export type PondRow = {
  id: string;
  pondId: string;
  farmId: string | null;
  pond: string;
  stocking: string;
  k: CycleKpis;
  status: PondStatus;
  hectares: number;
  lastWater: { taken_at: string; oxygen_mg_l: number | null; ph: number | null; temp_c: number | null } | null;
  weight: Point[];
  /** Peso por día de cultivo, para la curva de crecimiento. */
  growth: GrowthPoint[];
  oxygen: Point[];
  feedings: { date: string; kg: number }[];
  /** Qué se registró hoy (alimento, agua) y en la semana (muestreo). */
  today: TodayFlags;
  /** Mejor corrida anterior (de la piscina o de la finca), o null si no hay. */
  reference: Reference | null;
};

type Props = {
  company: string;
  day: string;
  rows: PondRow[];
  farms: { id: string; label: string }[];
  ranges: WaterRanges;
  isAdmin: boolean;
  ok?: string;
  estado?: string;
  /** Piscina abierta en el panel lateral (id del ciclo). */
  ver?: string;
  /** Filtros: camaronera (id) y piscina (id del ciclo). */
  camaronera?: string;
  piscina?: string;
};

const FILTERS: { id: "todas" | Light; label: string }[] = [
  { id: "todas", label: "Todas" },
  { id: "rojo", label: LIGHT_LABEL.rojo },
  { id: "amarillo", label: LIGHT_LABEL.amarillo },
  { id: "verde", label: LIGHT_LABEL.verde },
];

const TODAY_ITEMS: { accion: Accion; label: string; when: string; icon: React.ReactNode; key: "alimento" | "agua" | "muestreos" }[] = [
  { accion: "alimento", key: "alimento", label: "Alimento", when: "hoy", icon: <IconFeed size={18} /> },
  { accion: "agua", key: "agua", label: "Agua", when: "hoy", icon: <IconWater size={18} /> },
  { accion: "muestreos", key: "muestreos", label: "Muestreos", when: "últimos 7 días", icon: <IconSample size={18} /> },
];

const refLabel = (r: Reference) => r.table ? "Referencia: curva de la empresa (Ajustes)" : `Referencia: ${r.samePond ? "mejor corrida anterior de esta piscina" : `mejor corrida de la finca (${r.pond})`}, sembrada el ${fmtDate(r.stocking)}`;

export function DashboardView({ company, day, rows: allRows, farms, ranges, isAdmin, ok, estado, ver, camaronera, piscina }: Props) {
  // Filtros de camaronera y piscina: todo el tablero se calcula con las piscinas que quedan.
  const farmId = farms.some((f) => f.id === camaronera) ? camaronera : undefined;
  const inFarm = farmId ? allRows.filter((r) => r.farmId === farmId) : allRows;
  const pondId = inFarm.some((r) => r.id === piscina) ? piscina : undefined;
  const rows = pondId ? inFarm.filter((r) => r.id === pondId) : inFarm;
  const progress = todayProgress(rows.map((r) => r.today), day);
  const totals = farmTotals(rows);
  const farmFeed = feedByDay(rows.flatMap((r) => r.feedings), day, 14);
  const feed7 = farmFeed.slice(7).reduce((a, d) => a + d.y, 0);
  const feedPrev7 = farmFeed.slice(0, 7).reduce((a, d) => a + d.y, 0);
  const feedDelta = pctChange(feed7, feedPrev7);
  const count = (l: Light) => rows.filter((r) => r.status.light === l).length;
  const attention = rows.filter((r) => r.status.light !== "verde");
  const filter = FILTERS.some((f) => f.id === estado) ? (estado as "todas" | Light) : "todas";
  const visible = filter === "todas" ? rows : rows.filter((r) => r.status.light === filter);
  const selected = ver ? allRows.find((r) => r.id === ver) : undefined;
  // La curva: la piscina filtrada, la abierta en el panel o la que más atención pide.
  const focus = (pondId ? rows[0] : undefined) ?? (selected && rows.includes(selected) ? selected : undefined) ?? rows[0];
  const focusVs = focus?.reference ? vsReference(focus.growth, focus.reference.points) : null;
  const qs = (p: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    Object.entries({ camaronera: farmId, piscina: pondId, ...p }).forEach(([k, v]) => v && u.set(k, v));
    const s = u.toString();
    return s ? `/?${s}` : "/";
  };
  const estadoParam = filter === "todas" ? undefined : filter;

  return (
    <div className="dash">
      <header className="page-head">
        <div>
          <h1>Inicio</h1>
          <p className="page-sub">{company} · {fmtDate(day)} · {rows.length} {rows.length === 1 ? "piscina" : "piscinas"} en cultivo{rows.length !== allRows.length ? ` de ${allRows.length}` : ""}</p>
        </div>
        <div className="page-actions">
          <a href="/exportar" className="btn btn-ghost btn-sm">Exportar Excel</a>
          <Link href="/registrar" prefetch={false} className="btn btn-sm"><IconField size={18} /><span>Registrar</span></Link>
        </div>
      </header>
      <Flash ok={ok} />

      {allRows.length > 1 && (
        <form className="filter-bar" method="get" aria-label="Filtrar el tablero">
          {farms.length > 1 && (
            <label>Camaronera
              <select name="camaronera" defaultValue={farmId ?? ""}>
                <option value="">Todas</option>
                {farms.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
              </select>
            </label>
          )}
          <label>Piscina
            <select name="piscina" defaultValue={pondId ?? ""}>
              <option value="">Todas</option>
              {[...inFarm].sort((a, b) => a.pond.localeCompare(b.pond, "es", { numeric: true })).map((r) => <option key={r.id} value={r.id}>{r.pond}</option>)}
            </select>
          </label>
          {estadoParam && <input type="hidden" name="estado" value={estadoParam} />}
          <div className="form-end">
            <button>Filtrar</button>
            {(farmId || pondId) && <Link href="/" className="btn btn-ghost">Quitar filtros</Link>}
          </div>
        </form>
      )}

      {allRows.length === 0 ? (
        <section className="panel empty">
          <h2>Empieza en 3 pasos</h2>
          <ol className="steps">
            <li>{isAdmin ? <Link href="/piscinas">Crea tus piscinas</Link> : "Pide al administrador que cree las piscinas"} con su área en hectáreas.</li>
            <li>Registra la <b>siembra</b> de cada piscina (fecha y larvas).</li>
            <li>Cada día, usa <Link href="/registrar" prefetch={false}>Registrar</Link> en el celular para anotar alimento, agua y muestreos, con o sin señal.</li>
          </ol>
        </section>
      ) : (
        <>
          <section className="bento" aria-label="Resumen de la finca">
            <article className="tile tile-wide">
              <p className="tile-label">Biomasa en pie</p>
              <p className="tile-value">{fmt(totals.biomassLb)}<span className="unit">lb</span></p>
              <p className="tile-foot">{fmt(totals.ha, 1)} ha en producción · supervivencia {totals.survivalPct == null ? "sin conteos" : `${fmt(totals.survivalPct, 1)} %`}</p>
            </article>
            <article className="tile">
              <p className="tile-label">FCR de la finca</p>
              <p className="tile-value">{fmt(totals.fcr, 2)}</p>
              <p className="tile-foot">kg de alimento por kg producido</p>
            </article>
            <article className="tile">
              <p className="tile-label">Costo por libra</p>
              <p className="tile-value"><span className="unit unit-pre">USD</span>{fmt(totals.costPerLb, 2)}</p>
              <p className="tile-foot">Costo acumulado USD {fmt(totals.cost)}</p>
            </article>
            <article className="tile tile-wide">
              <div className="tile-row">
                <div>
                  <p className="tile-label">Alimento, últimos 7 días</p>
                  <p className="tile-value">{fmt(feed7)}<span className="unit">kg</span></p>
                </div>
                <Sparkline values={farmFeed.map((d) => d.y)} width={160} height={44} area className="spark-lg" />
              </div>
              <p className="tile-foot">
                {feedDelta == null ? "Sin datos de la semana anterior" : <><Delta value={feedDelta} /> frente a los 7 días anteriores</>}
              </p>
            </article>
            <article className={`tile tile-alerts${count("rojo") ? " has-critical" : ""}`}>
              <p className="tile-label">Estado de las piscinas</p>
              <ul className="tile-status">
                <li><Link href={qs({ estado: "rojo" })} scroll={false}><span className="dot rojo" />{count("rojo")} atender ya</Link></li>
                <li><Link href={qs({ estado: "amarillo" })} scroll={false}><span className="dot amarillo" />{count("amarillo")} revisar</Link></li>
                <li><Link href={qs({ estado: "verde" })} scroll={false}><span className="dot verde" />{count("verde")} al día</Link></li>
              </ul>
            </article>
          </section>

          <div className="dash-pair">
            <section className="panel" aria-labelledby="hoy">
              <header className="panel-head"><h2 id="hoy">Registros de hoy</h2><span className="panel-meta">{progress.total} {progress.total === 1 ? "piscina sembrada" : "piscinas sembradas"}</span></header>
              <ul className="today-list">
                {TODAY_ITEMS.map((it) => {
                  const done = progress[it.key];
                  const missing = progress.total - done;
                  const pct = progress.total ? Math.round((done / progress.total) * 100) : 0;
                  return (
                    <li key={it.key}>
                      <span className="today-icon" aria-hidden="true">{it.icon}</span>
                      <div className="today-main">
                        <p className="today-line"><b>{it.label}</b><span className="muted"> {it.when}</span><span className="today-count">{done} de {progress.total}</span></p>
                        <div className="meter" role="progressbar" aria-label={`${it.label}: ${done} de ${progress.total} piscinas`} aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={done}>
                          <span style={{ width: `${pct}%` }} />
                        </div>
                        <p className="today-sub">{missing > 0 ? `Faltan ${missing}` : "Completo"}</p>
                      </div>
                      {missing > 0 && <Link href={accionHref(it.accion)} prefetch={false} className="btn btn-ghost btn-sm">Registrar</Link>}
                    </li>
                  );
                })}
              </ul>
            </section>

            {focus && (
              <section className="panel" aria-labelledby="curva">
                <header className="panel-head">
                  <h2 id="curva">Curva de crecimiento · {focus.pond}</h2>
                  {focusVs && (
                    <span className={`status ${focusVs.diffPct <= -10 ? "amarillo" : "verde"}`}>
                      {focusVs.diffG >= 0 ? "+" : "−"}{fmt(Math.abs(focusVs.diffG), 1)} g frente a la referencia
                    </span>
                  )}
                </header>
                <div className="panel-body">
                  <GrowthChart title="Peso promedio (g) por día de cultivo" points={focus.growth} reference={focus.reference ? { label: refLabel(focus.reference), points: focus.reference.points } : null} />
                </div>
                <p className="panel-foot">
                  {focusVs
                    ? `Al día ${focusVs.d}: ${fmt(Math.abs(focusVs.diffPct), 0)} % ${focusVs.diffG >= 0 ? "por encima" : "por debajo"} de la referencia. `
                    : focus.reference ? "La referencia no llega a este día de cultivo. " : "Aún no hay una corrida cerrada con 3 muestreos o más para comparar; puedes cargar tu propia curva en Ajustes. "}
                  {!pondId && rows.length > 1 && "Elige una piscina en el filtro para ver su curva."}
                </p>
              </section>
            )}
          </div>

          {attention.length > 0 && (
            <section className="panel" aria-labelledby="atencion">
              <header className="panel-head"><h2 id="atencion">Requiere atención</h2><span className="count">{attention.length}</span></header>
              <ul className="alert-list">
                {attention.map((r) => (
                  <li key={r.id}>
                    <Link href={qs({ estado: estadoParam, ver: r.id })} scroll={false}>
                      <span className={`dot ${r.status.light}`} aria-hidden="true" />
                      <b>{r.pond}</b>
                      <span className="alert-text">{r.status.reasons.join(" · ")}</span>
                      <span className={`status ${r.status.light}`}>{r.status.label}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="panel" aria-labelledby="control">
            <header className="panel-head">
              <h2 id="control">Control de piscinas</h2>
              <nav className="chips" aria-label="Filtrar por estado">
                {FILTERS.map((f) => (
                  <Link key={f.id} href={qs({ estado: f.id === "todas" ? undefined : f.id })} aria-current={filter === f.id ? "true" : undefined} scroll={false} replace>
                    {f.label}<span className="chip-n">{f.id === "todas" ? rows.length : count(f.id)}</span>
                  </Link>
                ))}
              </nav>
            </header>
            <div className="table-wrap">
              <table className="ponds">
                <thead>
                  <tr>
                    <th scope="col">Piscina</th>
                    <th scope="col">Estado</th>
                    <th scope="col" className="num">Días</th>
                    <th scope="col" className="num">Peso</th>
                    <th scope="col" className="num hide-sm">g/sem</th>
                    <th scope="col" className="num hide-sm">Superv.</th>
                    <th scope="col" className="num">FCR</th>
                    <th scope="col" className="num hide-sm">USD/lb</th>
                    <th scope="col" className="num hide-sm">Biomasa</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((r) => (
                    <tr key={r.id} className={r.id === ver ? "is-selected" : undefined}>
                      <th scope="row">
                        <Link href={qs({ estado: estadoParam, ver: r.id })} scroll={false} className="row-link">{r.pond}</Link>
                        <span className="cell-sub">{fmt(r.hectares, 1)} ha</span>
                      </th>
                      <td><span className={`status ${r.status.light}`}>{r.status.label}</span></td>
                      <td className="num">{r.k.daysOfCulture}</td>
                      <td className="num">
                        <span className="with-spark"><Sparkline values={r.weight.map((p) => p.y)} width={56} height={20} className="hide-sm" />{fmt(r.k.avgWeightG, 1)} g</span>
                      </td>
                      <td className="num hide-sm">{fmt(r.k.weeklyGrowthG, 2)}</td>
                      <td className="num hide-sm">{r.k.survivalPct == null ? "sin conteo" : `${fmt(r.k.survivalPct, 1)} %`}</td>
                      <td className="num">{fmt(r.k.fcr, 2)}</td>
                      <td className="num hide-sm">{fmt(r.k.costPerLb, 2)}</td>
                      <td className="num hide-sm">{fmt(r.k.biomassLb)} lb</td>
                    </tr>
                  ))}
                  {visible.length === 0 && <tr><td colSpan={9} className="muted">Ninguna piscina en este estado.</td></tr>}
                </tbody>
              </table>
            </div>
            <p className="panel-foot">Toca una piscina para ver el detalle. Revisar: sin lectura de agua en {WATER_MAX_HOURS} h, sin muestreo en {SAMPLING_MAX_DAYS} días o caída del alimento. Atender ya: agua fuera de rango o caída fuerte de supervivencia.</p>
          </section>
        </>
      )}

      {selected && (
        <Drawer title={`Piscina ${selected.pond}`} closeHref={qs({ estado: estadoParam })}>
          <div className="drawer-status">
            <span className={`status ${selected.status.light}`}>{selected.status.label}</span>
            <ul>{selected.status.reasons.map((x) => <li key={x}>{x}</li>)}</ul>
          </div>
          <p className="muted small">Sembrada el {fmtDate(selected.stocking)} · {selected.k.daysOfCulture} días · {fmt(selected.hectares, 2)} ha</p>

          <div className="drawer-actions">
            <Link href={`/registrar?accion=alimento&ciclo=${selected.id}`} prefetch={false} className="btn"><IconField size={18} />Registrar</Link>
            <Link href={`/ciclos/${selected.id}`} className="btn btn-ghost">Ver ciclo completo</Link>
          </div>

          <h3 className="section-label">Producción</h3>
          <dl className="metric-grid">
            <Metric label="Peso promedio" value={`${fmt(selected.k.avgWeightG, 1)} g`} />
            <Metric label="Crecimiento" value={`${fmt(selected.k.weeklyGrowthG, 2)} g/sem`} />
            <Metric label="Supervivencia" value={selected.k.survivalPct == null ? "sin conteo" : `${fmt(selected.k.survivalPct, 1)} %`} />
            <Metric label="Biomasa" value={`${fmt(selected.k.biomassLb)} lb`} />
            <Metric label="Alimento" value={`${fmt(selected.k.feedKg)} kg`} />
            <Metric label="FCR" value={fmt(selected.k.fcr, 2)} />
          </dl>
          <GrowthChart title="Curva de crecimiento (g por día de cultivo)" points={selected.growth} reference={selected.reference ? { label: refLabel(selected.reference), points: selected.reference.points } : null} />

          <h3 className="section-label">Agua</h3>
          {selected.lastWater ? (
            <>
              <dl className="metric-grid">
                <Metric label="Oxígeno" value={selected.lastWater.oxygen_mg_l != null ? `${fmt(selected.lastWater.oxygen_mg_l, 1)} mg/L` : "—"} bad={selected.lastWater.oxygen_mg_l != null && selected.lastWater.oxygen_mg_l < ranges.oxygenMin} />
                <Metric label="pH" value={fmt(selected.lastWater.ph, 1)} bad={selected.lastWater.ph != null && (selected.lastWater.ph < ranges.phMin || selected.lastWater.ph > ranges.phMax)} />
                <Metric label="Temperatura" value={selected.lastWater.temp_c != null ? `${fmt(selected.lastWater.temp_c, 1)} °C` : "—"} bad={selected.lastWater.temp_c != null && (selected.lastWater.temp_c < ranges.tempMin || selected.lastWater.temp_c > ranges.tempMax)} />
              </dl>
              <p className="muted small">Última lectura: {fmtDateTime(selected.lastWater.taken_at)}</p>
              <div className="trend">
                <span className="trend-label">Oxígeno (línea: mínimo {ranges.oxygenMin})</span>
                <Sparkline values={selected.oxygen.map((p) => p.y)} width={280} height={48} reference={ranges.oxygenMin} className="spark-lg" />
              </div>
            </>
          ) : <p className="muted small">Sin lecturas de agua todavía.</p>}

          <h3 className="section-label">Dinero</h3>
          <dl className="metric-grid">
            <Metric label="Costo total" value={`USD ${fmt(selected.k.totalCost)}`} />
            <Metric label="Costo por libra" value={`USD ${fmt(selected.k.costPerLb, 2)}`} />
            <Metric label="Costo ha·día" value={`USD ${fmt(selected.k.costPerHaDay, 2)}`} />
          </dl>
          <p className="small"><a href={`/ciclos/${selected.id}/excel`}>Descargar Excel de este ciclo</a></p>
        </Drawer>
      )}
    </div>
  );
}

