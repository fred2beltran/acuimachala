import Link from "next/link";
import { Drawer } from "@/components/Drawer";
import { FarmPondSelects, FilterForm } from "@/components/FilterForm";
import { Flash } from "@/components/Flash";
import { GrowthChart } from "@/components/GrowthChart";
import { Sparkline } from "@/components/Sparkline";
import { IconFeed, IconField, IconSample, IconWater } from "@/components/icons";
import { accionHref, type Accion } from "@/lib/acciones";
import { todayProgress, vsReference, type GrowthPoint, type Reference, type TodayFlags } from "@/lib/crecimiento";
import { IndicatorInfo } from "@/components/IndicatorInfo";
import { Delta, Metric } from "@/components/Metric";
import { fmt } from "@/lib/data";
import { farmTotals, feedByDay, pctChange } from "@/lib/dashboard";
import { fmtDate, fmtDateTime } from "@/lib/format";
import type { CycleKpis, WaterRanges } from "@/lib/kpis";
import { LIGHT_LABEL, SAMPLING_MAX_DAYS, todoFor, WATER_MAX_HOURS, type Light, type PondStatus, type Todo } from "@/lib/pond-status";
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

const LIGHTS: Light[] = ["rojo", "amarillo", "verde"];
const TODO_LABEL: Record<Todo["accion"], string> = { alimento: "alimento", agua: "agua", muestreos: "muestreo" };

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
        <FilterForm key={`${farmId ?? ""}|${pondId ?? ""}|${estadoParam ?? ""}`} label="Filtrar el tablero">
          <FarmPondSelects farms={farms} ponds={allRows.map((r) => ({ id: r.id, name: r.pond, farmId: r.farmId }))} farmId={farmId} pondId={pondId} />
          {estadoParam && <input type="hidden" name="estado" value={estadoParam} />}
          {(farmId || pondId) && <div className="form-end"><Link href={estadoParam ? `/?estado=${estadoParam}` : "/"} scroll={false} className="btn btn-ghost">Quitar filtros</Link></div>}
        </FilterForm>
      )}

      {allRows.length === 0 ? (
        <section className="panel empty">
          <h2>Cómo empezar</h2>
          <ol className="steps">
            <li><b>Preparar:</b> {isAdmin ? <Link href="/piscinas">crea tus piscinas</Link> : "pide al administrador que cree las piscinas"} con su área en hectáreas.</li>
            <li><b>Sembrar:</b> {isAdmin ? <Link href="/piscinas/siembra">registra la siembra</Link> : "la administración registra la siembra"} de cada piscina (fecha y larvas).</li>
            <li><b>Engorde:</b> cada día, en <Link href="/registrar" prefetch={false}>Registrar</Link>, anota alimento y agua; una vez por semana, el muestreo. Funciona con o sin señal.</li>
            <li><b>Cosechar y cerrar:</b> al final, la administración registra la cosecha y cierra el ciclo.</li>
          </ol>
          <p className="muted small">Los costos y la contabilidad se calculan solos con lo que se registra.</p>
        </section>
      ) : (
        <>
          <section className={`panel semaforo${count("rojo") ? " has-critical" : ""}`} aria-labelledby="semaforo">
            <header className="panel-head">
              <h2 id="semaforo">Semáforo de piscinas<IndicatorInfo k="estado" scope="s" /></h2>
              <span className="panel-meta">Lo primero que hay que atender hoy</span>
            </header>
            <div className="sema-counts">
              {LIGHTS.map((l) => (
                <Link key={l} href={qs({ estado: filter === l ? undefined : l })} scroll={false} className={`sema-count ${l}`} aria-current={filter === l ? "true" : undefined}>
                  <span className={`dot ${l}`} aria-hidden="true" />
                  <b>{count(l)}</b>
                  <span>{LIGHT_LABEL[l]}</span>
                </Link>
              ))}
            </div>
            {attention.length === 0 ? (
              <p className="panel-body muted">Todas las piscinas están al día: agua en rango, alimento y muestreos registrados.</p>
            ) : (
              <ul className="sema-list">
                {attention.map((r) => {
                  const todo = todoFor(r.status.reasons[0] ?? "");
                  const farm = farms.length > 1 ? farms.find((f) => f.id === r.farmId)?.label : undefined;
                  return (
                    <li key={r.id}>
                      <span className={`status ${r.status.light}`}>{r.status.label}</span>
                      <div className="sema-main">
                        <Link href={qs({ estado: estadoParam, ver: r.id })} scroll={false} className="row-link">{r.pond}{farm && <span className="muted"> · {farm}</span>}</Link>
                        <span className="sema-why">{r.status.reasons.join(" · ")}</span>
                        <span className="sema-todo"><b>Qué hacer:</b> {todo.text}</span>
                        <span className="sema-kpis">Día {r.k.daysOfCulture} · peso {fmt(r.k.avgWeightG, 1)} g · supervivencia {r.k.survivalPct == null ? "sin conteo" : `${fmt(r.k.survivalPct, 0)} %`} · FCR {fmt(r.k.fcr, 2)}</span>
                      </div>
                      <Link href={accionHref(todo.accion, r.id)} prefetch={false} className="btn btn-ghost btn-sm">Registrar {TODO_LABEL[todo.accion]}</Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="bento" aria-label="Resumen de la finca">
            <article className="tile tile-wide">
              <p className="tile-label">Biomasa en pie<IndicatorInfo k="biomasa" scope="t" /></p>
              <p className="tile-value">{fmt(totals.biomassLb)}<span className="unit">lb</span></p>
              <p className="tile-foot">Libras de camarón en las piscinas hoy · {fmt(totals.ha, 1)} ha en producción</p>
            </article>
            <article className="tile">
              <p className="tile-label">FCR de la finca<IndicatorInfo k="fcr" scope="t" /></p>
              <p className="tile-value">{fmt(totals.fcr, 2)}</p>
              <p className="tile-foot">kg de alimento por cada kg de camarón (menos es mejor)</p>
            </article>
            <article className="tile">
              <p className="tile-label">Supervivencia<IndicatorInfo k="supervivencia" scope="t" /></p>
              <p className="tile-value">{totals.survivalPct == null ? "—" : <>{fmt(totals.survivalPct, 1)}<span className="unit">%</span></>}</p>
              <p className="tile-foot">{totals.survivalPct == null ? "Falta un conteo de población" : "Camarones vivos de cada 100 sembrados"}</p>
            </article>
            <article className="tile tile-wide tile-full">
              <div className="tile-row">
                <div>
                  <p className="tile-label">Alimento, últimos 7 días<IndicatorInfo k="alimento7" scope="t" /></p>
                  <p className="tile-value">{fmt(feed7)}<span className="unit">kg</span></p>
                </div>
                <Sparkline values={farmFeed.map((d) => d.y)} width={160} height={44} area className="spark-lg" />
              </div>
              <p className="tile-foot">
                {feedDelta == null ? "Sin datos de la semana anterior" : <><Delta value={feedDelta} /> frente a los 7 días anteriores</>}
              </p>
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
                      <td className="num hide-sm">{fmt(r.k.biomassLb)} lb</td>
                    </tr>
                  ))}
                  {visible.length === 0 && <tr><td colSpan={8} className="muted">Ninguna piscina en este estado.</td></tr>}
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
            <Metric info="peso" label="Peso promedio" value={`${fmt(selected.k.avgWeightG, 1)} g`} />
            <Metric info="crecimiento" label="Crecimiento" value={`${fmt(selected.k.weeklyGrowthG, 2)} g/sem`} />
            <Metric info="supervivencia" label="Supervivencia" value={selected.k.survivalPct == null ? "sin conteo" : `${fmt(selected.k.survivalPct, 1)} %`} />
            <Metric info="biomasa" label="Biomasa" value={`${fmt(selected.k.biomassLb)} lb`} />
            <Metric info="alimento" label="Alimento" value={`${fmt(selected.k.feedKg)} kg`} />
            <Metric info="fcr" label="FCR" value={fmt(selected.k.fcr, 2)} />
          </dl>
          <GrowthChart title="Curva de crecimiento (g por día de cultivo)" points={selected.growth} reference={selected.reference ? { label: refLabel(selected.reference), points: selected.reference.points } : null} />

          <h3 className="section-label">Agua</h3>
          {selected.lastWater ? (
            <>
              <dl className="metric-grid">
                <Metric info="oxigeno" label="Oxígeno" value={selected.lastWater.oxygen_mg_l != null ? `${fmt(selected.lastWater.oxygen_mg_l, 1)} mg/L` : "—"} bad={selected.lastWater.oxygen_mg_l != null && selected.lastWater.oxygen_mg_l < ranges.oxygenMin} />
                <Metric info="ph" label="pH" value={fmt(selected.lastWater.ph, 1)} bad={selected.lastWater.ph != null && (selected.lastWater.ph < ranges.phMin || selected.lastWater.ph > ranges.phMax)} />
                <Metric info="temperatura" label="Temperatura" value={selected.lastWater.temp_c != null ? `${fmt(selected.lastWater.temp_c, 1)} °C` : "—"} bad={selected.lastWater.temp_c != null && (selected.lastWater.temp_c < ranges.tempMin || selected.lastWater.temp_c > ranges.tempMax)} />
              </dl>
              <p className="muted small">Última lectura: {fmtDateTime(selected.lastWater.taken_at)}</p>
              <div className="trend">
                <span className="trend-label">Oxígeno (línea: mínimo {ranges.oxygenMin})</span>
                <Sparkline values={selected.oxygen.map((p) => p.y)} width={280} height={48} reference={ranges.oxygenMin} className="spark-lg" />
              </div>
            </>
          ) : <p className="muted small">Sin lecturas de agua todavía.</p>}

          {isAdmin && <>
          <h3 className="section-label">Dinero</h3>
          <dl className="metric-grid">
            <Metric info="costoTotal" label="Costo total" value={`USD ${fmt(selected.k.totalCost)}`} />
            <Metric info="costoLb" label="Costo por libra" value={`USD ${fmt(selected.k.costPerLb, 2)}`} />
            <Metric info="costoHaDia" label="Costo ha·día" value={`USD ${fmt(selected.k.costPerHaDay, 2)}`} />
          </dl>
          </>}
          <p className="small"><a href={`/ciclos/${selected.id}/excel`}>Descargar Excel de este ciclo</a></p>
        </Drawer>
      )}
    </div>
  );
}

