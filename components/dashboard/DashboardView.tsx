import Link from "next/link";
import { ConnectionBadge } from "@/components/ConnectionBadge";
import { Drawer } from "@/components/Drawer";
import { FarmPondSelects, FilterForm } from "@/components/FilterForm";
import { Flash } from "@/components/Flash";
import { GrowthChart } from "@/components/GrowthChart";
import { ScopeToggle } from "@/components/ScopeToggle";
import { Sparkline } from "@/components/Sparkline";
import { IconField, IconFeed, IconSample, IconWater } from "@/components/icons";
import type { ReportScope } from "@/lib/doc-ref";
import { accionHref, type Accion } from "@/lib/acciones";
import { todayProgress, vsReference, type GrowthPoint, type Reference, type TodayFlags } from "@/lib/crecimiento";
import { countPerLb, type Projection } from "@/lib/proyeccion";
import { IndicatorInfo } from "@/components/IndicatorInfo";
import { Delta, Metric } from "@/components/Metric";
import { fmt } from "@/lib/data";
import { ejemplosFinca, type Ejemplos } from "@/lib/ejemplos";
import { farmTotals, feedByDay, pctChange } from "@/lib/dashboard";
import { fmtDate, fmtDateTime } from "@/lib/format";
import type { CycleKpis, WaterRanges } from "@/lib/kpis";
import { LIGHT_LABEL, todoFor, type Light, type PondStatus, type Todo } from "@/lib/pond-status";
import type { Point } from "@/lib/series";

// Vista del Inicio (gerencia), en el orden de las plataformas del sector: primero lo que hay que
// atender hoy (semáforo y registros que faltan), luego los indicadores de la finca y el control
// de piscinas por camaronera (talla, referencia y cosecha estimada); la curva y el detalle van en
// el panel lateral de cada piscina. Solo presenta: los datos llegan calculados desde la página.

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
  /** Cosecha estimada con el peso objetivo (lib/proyeccion.ts). */
  projection: Projection;
  /** Ejemplos del «+» con los números de esta piscina (lib/ejemplos.ts). */
  ej: Ejemplos;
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
  scope?: ReportScope;
  scopeLabel?: string;
  activeCode?: string;
  activeName?: string;
  activeConnectionId?: string | null;
  connections?: { id: string; code?: string | null; is_default?: boolean | null }[];
  allCodes?: string[];
};

const FILTERS: { id: "todas" | Light; label: string }[] = [
  { id: "todas", label: "Todas" },
  { id: "rojo", label: LIGHT_LABEL.rojo },
  { id: "amarillo", label: LIGHT_LABEL.amarillo },
  { id: "verde", label: LIGHT_LABEL.verde },
];

const TODO_LABEL: Record<Todo["accion"], string> = { alimento: "alimento", agua: "agua", muestreos: "muestreo" };

const TODAY_ITEMS: { accion: Accion; label: string; when: string; icon: React.ReactNode; key: "alimento" | "agua" | "muestreos" }[] = [
  { accion: "alimento", key: "alimento", label: "Alimento", when: "hoy", icon: <IconFeed size={18} /> },
  { accion: "agua", key: "agua", label: "Agua", when: "hoy", icon: <IconWater size={18} /> },
  { accion: "muestreos", key: "muestreos", label: "Muestreos", when: "últimos 7 días", icon: <IconSample size={18} /> },
];

const refLabel = (r: Reference) => r.table ? "Referencia: curva de la empresa (Ajustes)" : `Referencia: ${r.samePond ? "mejor corrida anterior de esta piscina" : `mejor corrida de la finca (${r.pond})`}, sembrada el ${fmtDate(r.stocking)}`;

export function DashboardView({
  company, day, rows: allRows, farms, ranges, isAdmin, ok, estado, ver, camaronera, piscina,
  scope = "active", scopeLabel, activeCode = "ERP", activeName, activeConnectionId, connections = [], allCodes = [],
}: Props) {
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
  const ejFinca = ejemplosFinca(rows, totals, feed7, feedPrev7);
  const count = (l: Light) => rows.filter((r) => r.status.light === l).length;
  const filter = FILTERS.some((f) => f.id === estado) ? (estado as "todas" | Light) : "todas";
  const visible = filter === "todas" ? rows : rows.filter((r) => r.status.light === filter);
  const selected = ver ? allRows.find((r) => r.id === ver) : undefined;
  const selectedVs = selected?.reference ? vsReference(selected.growth, selected.reference.points) : null;
  // Control de piscinas agrupado por camaronera (P01 se repite entre fincas); con una sola, sin grupos.
  const farmLabel = new Map(farms.map((f) => [f.id, f.label]));
  const groupIds = [...farms.map((f) => f.id as string | null), null].filter((id) => visible.some((r) => r.farmId === id));
  const groups = groupIds.length > 1
    ? groupIds.map((id) => ({ id, label: id ? farmLabel.get(id) ?? "Camaronera" : "Sin camaronera", rows: visible.filter((r) => r.farmId === id) }))
    : [{ id: "todas", label: "", rows: visible }];
  const attention = count("rojo") + count("amarillo");
  const ambitoParam = scope === "all" ? "todos" : undefined;
  const qs = (p: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    Object.entries({ camaronera: farmId, piscina: pondId, ambito: ambitoParam, ...p }).forEach(([k, v]) => v && u.set(k, v));
    const s = u.toString();
    return s ? `/?${s}` : "/";
  };
  const estadoParam = filter === "todas" ? undefined : filter;

  return (
    <div className="dash">
      <header className="page-head">
        <div>
          <h1>
            Inicio{" "}
            {scope === "all"
              ? <ConnectionBadge code={allCodes.join(" + ")} tone="all" size="md" />
              : activeConnectionId
                ? <ConnectionBadge code={activeCode} name={activeName} connections={connections} connectionId={activeConnectionId} size="md" />
                : null}
          </h1>
          <p className="page-sub">
            {company}{scopeLabel ? ` · ${scopeLabel}` : ""} · {fmtDate(day)} · {rows.length} {rows.length === 1 ? "piscina" : "piscinas"} en cultivo{rows.length !== allRows.length ? ` de ${allRows.length}` : ""}
          </p>
        </div>
        <div className="page-actions" style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "center" }}>
          <ScopeToggle
            basePath="/"
            params={{ camaronera: farmId, piscina: pondId, estado: estadoParam }}
            scope={scope}
            activeCode={activeCode}
            allCodes={allCodes}
          />
          <a href={ambitoParam ? "/exportar?ambito=todos" : "/exportar"} className="btn btn-ghost btn-sm">Exportar Excel</a>
          <Link href="/registrar" prefetch={false} className="btn btn-sm"><IconField size={18} /><span>Registrar</span></Link>
        </div>
      </header>
      <Flash ok={ok} />

      {scope === "all" && (
        <div className="scope-banner" role="status">
          <span><b>Vista consolidada ({allCodes.join(" + ")}) · Solo lectura:</b> agrega costos, alimento y cosechas de todas las conexiones (muestreos y agua son globales).</span>
        </div>
      )}

      {allRows.length > 1 && (
        <FilterForm key={`${farmId ?? ""}|${pondId ?? ""}|${estadoParam ?? ""}|${ambitoParam ?? ""}`} label="Filtrar el tablero">
          {ambitoParam && <input type="hidden" name="ambito" value={ambitoParam} />}
          <FarmPondSelects farms={farms} ponds={allRows.map((r) => ({ id: r.id, name: r.pond, farmId: r.farmId }))} farmId={farmId} pondId={pondId} />
          {estadoParam && <input type="hidden" name="estado" value={estadoParam} />}
          {(farmId || pondId) && <div className="form-end"><Link href={qs({ camaronera: undefined, piscina: undefined, estado: estadoParam })} scroll={false} className="btn btn-ghost">Quitar filtros</Link></div>}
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
          <section className="panel hoy" aria-labelledby="hoy">
            <header className="panel-head"><h2 id="hoy">Hoy</h2><span className="panel-meta">{progress.total} {progress.total === 1 ? "piscina sembrada" : "piscinas sembradas"}</span></header>
              <div className="hoy-estado">
                <p className="today-line"><b>Estado de las piscinas</b></p>
                {attention === 0 ? (
                  <p className="hoy-ok"><span className="status verde">{LIGHT_LABEL.verde}</span> Todas al día</p>
                ) : (
                  <ul className="hoy-luces">
                    {(["rojo", "amarillo"] as const).filter((l) => count(l) > 0).map((l) => (
                      <li key={l}>
                        <Link href={`${qs({ estado: l })}#control`} scroll={false}>
                          <span className={`status ${l}`}>{LIGHT_LABEL[l]}</span>
                          <b>{count(l)}</b><span className="muted">{count(l) === 1 ? "piscina" : "piscinas"}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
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

          <section className="bento bento-4" aria-label="Resumen de la finca">
            <article className="tile">
              <p className="tile-label">Biomasa en pie<IndicatorInfo k="biomasa" scope="t" ejemplo={ejFinca.biomasa} /></p>
              <p className="tile-value">{fmt(totals.biomassLb)}<span className="unit">lb</span></p>
              <p className="tile-foot">Libras de camarón en las piscinas hoy · {fmt(totals.ha, 1)} ha</p>
            </article>
            <article className="tile">
              <p className="tile-label">FCR de la finca<IndicatorInfo k="fcr" scope="t" ejemplo={ejFinca.fcr} /></p>
              <p className="tile-value">{fmt(totals.fcr, 2)}</p>
              <p className="tile-foot">kg de alimento por kg de camarón (menos es mejor)</p>
            </article>
            <article className="tile">
              <p className="tile-label">Supervivencia<IndicatorInfo k="supervivencia" scope="t" ejemplo={ejFinca.supervivencia} /></p>
              <p className="tile-value">{totals.survivalPct == null ? "—" : <>{fmt(totals.survivalPct, 1)}<span className="unit">%</span></>}</p>
              <p className="tile-foot">{totals.survivalPct == null ? "Falta un conteo de población" : "Vivos de cada 100 sembrados"}</p>
            </article>
            <article className="tile">
              <p className="tile-label">Rendimiento<IndicatorInfo k="rendimiento" scope="t" /></p>
              <p className="tile-value">{totals.lbHa == null ? "—" : <>{fmt(totals.lbHa)}<span className="unit">lb/ha</span></>}</p>
              <p className="tile-foot">{totals.lbHa == null ? "Falta un muestreo con peso" : "Libras por hectárea, en pie y cosechadas"}</p>
            </article>
            <article className="tile tile-wide tile-full">
              <div className="tile-row">
                <div>
                  <p className="tile-label">Alimento, últimos 7 días<IndicatorInfo k="alimento7" scope="t" ejemplo={ejFinca.alimento7} /></p>
                  <p className="tile-value">{fmt(feed7)}<span className="unit">kg</span></p>
                </div>
                <Sparkline values={farmFeed.map((d) => d.y)} width={160} height={44} area className="spark-lg" />
              </div>
              <p className="tile-foot">
                {feedDelta == null ? "Sin datos de la semana anterior" : <><Delta value={feedDelta} /> frente a los 7 días anteriores</>}
              </p>
            </article>
          </section>

          <section className="panel" aria-labelledby="control">
            <header className="panel-head">
              <h2 id="control">Control de piscinas<IndicatorInfo k="estado" scope="s" /></h2>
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
                    <th scope="col" className="num hide-sm">Vs. ref.</th>
                    <th scope="col" className="num hide-sm">Superv.</th>
                    <th scope="col" className="num">FCR</th>
                    <th scope="col" className="num hide-sm">Biomasa</th>
                    <th scope="col" className="num">Cosecha<IndicatorInfo k="proyeccion" scope="th" /></th>
                  </tr>
                </thead>
                {groups.map((g) => (
                  <tbody key={g.id ?? "sin"}>
                    {groups.length > 1 && <tr className="group-row"><th scope="rowgroup" colSpan={COLS}>{g.label} <span className="muted">· {g.rows.length} {g.rows.length === 1 ? "piscina" : "piscinas"}</span></th></tr>}
                    {g.rows.map((r) => <PondTr key={r.id} r={r} selected={r.id === ver} href={qs({ estado: estadoParam, ver: r.id })} />)}
                  </tbody>
                ))}
                {visible.length === 0 && <tbody><tr><td colSpan={COLS} className="muted">Ninguna piscina en este estado.</td></tr></tbody>}
              </table>
            </div>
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
            <Link href={`/registrar?accion=agua&ciclo=${selected.id}`} prefetch={false} className="btn"><IconField size={18} />Registrar</Link>
            <Link href={`/ciclos/${selected.id}`} className="btn btn-ghost">Ver ciclo completo</Link>
          </div>

          <h3 className="section-label">Producción</h3>
          <dl className="metric-grid">
            <Metric ej={selected.ej} info="peso" label="Peso promedio" value={`${fmt(selected.k.avgWeightG, 1)} g`} />
            <Metric ej={selected.ej} info="talla" label="Talla" value={countPerLb(selected.k.avgWeightG) == null ? "—" : `${fmt(countPerLb(selected.k.avgWeightG))} cam/lb`} />
            <Metric ej={selected.ej} info="crecimiento" label="Crecimiento" value={`${fmt(selected.k.weeklyGrowthG, 2)} g/sem`} />
            <Metric ej={selected.ej} info="supervivencia" label="Supervivencia" value={selected.k.survivalPct == null ? "sin conteo" : `${fmt(selected.k.survivalPct, 1)} %`} />
            <Metric ej={selected.ej} info="biomasa" label="Biomasa" value={`${fmt(selected.k.biomassLb)} lb`} />
            <Metric ej={selected.ej} info="alimento" label="Alimento" value={`${fmt(selected.k.feedKg)} kg`} />
            <Metric ej={selected.ej} info="fcr" label="FCR" value={fmt(selected.k.fcr, 2)} />
            <Metric ej={selected.ej} info="referencia" label="Frente a la referencia" value={selectedVs ? `${selectedVs.diffG >= 0 ? "+" : "−"}${fmt(Math.abs(selectedVs.diffG), 1)} g` : "—"} sub={selectedVs ? `Día ${selectedVs.d}` : undefined} />
            <Metric ej={selected.ej} info="proyeccion" label="Cosecha estimada" value={projectionText(selected.projection)} sub={projectionSub(selected.projection)} />
          </dl>
          <GrowthChart title="Curva de crecimiento (g por día de cultivo)" points={selected.growth} reference={selected.reference ? { label: refLabel(selected.reference), points: selected.reference.points } : null} />

          <h3 className="section-label">Agua</h3>
          {selected.lastWater ? (
            <>
              <dl className="metric-grid">
                <Metric ej={selected.ej} info="oxigeno" label="Oxígeno" value={selected.lastWater.oxygen_mg_l != null ? `${fmt(selected.lastWater.oxygen_mg_l, 1)} mg/L` : "—"} bad={selected.lastWater.oxygen_mg_l != null && selected.lastWater.oxygen_mg_l < ranges.oxygenMin} />
                <Metric ej={selected.ej} info="ph" label="pH" value={fmt(selected.lastWater.ph, 1)} bad={selected.lastWater.ph != null && (selected.lastWater.ph < ranges.phMin || selected.lastWater.ph > ranges.phMax)} />
                <Metric ej={selected.ej} info="temperatura" label="Temperatura" value={selected.lastWater.temp_c != null ? `${fmt(selected.lastWater.temp_c, 1)} °C` : "—"} bad={selected.lastWater.temp_c != null && (selected.lastWater.temp_c < ranges.tempMin || selected.lastWater.temp_c > ranges.tempMax)} />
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
            <Metric ej={selected.ej} info="costoTotal" label="Costo total" value={`USD ${fmt(selected.k.totalCost)}`} />
            <Metric ej={selected.ej} info="costoLb" label="Costo por libra" value={`USD ${fmt(selected.k.costPerLb, 2)}`} />
            <Metric ej={selected.ej} info="costoHaDia" label="Costo ha·día" value={`USD ${fmt(selected.k.costPerHaDay, 2)}`} />
          </dl>
          </>}
          <p className="small"><a href={`/ciclos/${selected.id}/excel`}>Descargar Excel de este ciclo</a></p>
        </Drawer>
      )}
    </div>
  );
}


/**
 * «+» junto al estado de una piscina en rojo o amarillo: abre el motivo, qué hacer y el botón
 * para registrar. Siempre visible (no lo oculta el modo explicativo): es lo que hay que atender.
 */
function StatusTodo({ row }: { row: PondRow }) {
  const id = `todo-${row.id}`;
  const todos = row.status.reasons.map((reason) => ({ reason, todo: todoFor(reason) }));
  const main = todos[0]?.todo ?? todoFor("");
  return (
    <>
      <button type="button" className="todo-btn" popoverTarget={id} aria-label={`Motivo y qué hacer: ${row.pond}`} title="Motivo y qué hacer">+</button>
      <span id={id} popover="auto" className="todo-pop" role="dialog" aria-label={`Piscina ${row.pond}`}>
        <span className="ind-pop-head">
          <b>Piscina {row.pond} · <span className={`status ${row.status.light}`}>{row.status.label}</span></b>
          <button type="button" className="ind-close" popoverTarget={id} popoverTargetAction="hide" aria-label="Cerrar">×</button>
        </span>
        {todos.map(({ reason, todo }) => (
          <span key={reason} className="ind-sec"><b>{reason}</b>{todo.text}</span>
        ))}
        <Link href={accionHref(main.accion, row.id)} prefetch={false} className="btn btn-sm">Registrar {TODO_LABEL[main.accion]}</Link>
      </span>
    </>
  );
}

const COLS = 10;

/** Texto corto de la cosecha estimada. */
function projectionText(p: Projection): string {
  if (p.kind === "lista") return "Lista";
  if (p.kind === "fecha") return fmtDate(p.date, { year: false });
  return "—";
}
function projectionSub(p: Projection): string {
  const obj = `objetivo ${fmt(p.targetG, 1)} g`;
  if (p.kind === "lista") return `Llegó al ${obj}`;
  if (p.kind === "fecha") return `${p.daysLeft === 0 ? "ya debería estar" : `en ${p.daysLeft} ${p.daysLeft === 1 ? "día" : "días"}`} · ${obj}`;
  return p.reason;
}

/** Fila del control de piscinas: estado con su «+», talla bajo el peso, referencia y cosecha estimada. */
function PondTr({ r, selected, href }: { r: PondRow; selected: boolean; href: string }) {
  const vs = r.reference ? vsReference(r.growth, r.reference.points) : null;
  const talla = countPerLb(r.k.avgWeightG);
  const p = r.projection;
  return (
    <tr className={selected ? "is-selected" : undefined}>
      <th scope="row">
        <Link href={href} scroll={false} className="row-link">{r.pond}</Link>
        <span className="cell-sub">{fmt(r.hectares, 1)} ha</span>
      </th>
      <td><span className="estado-cell"><span className={`status ${r.status.light}`}>{r.status.label}</span>{r.status.light !== "verde" && <StatusTodo row={r} />}</span></td>
      <td className="num">{r.k.daysOfCulture}</td>
      <td className="num">
        <span className="with-spark"><Sparkline values={r.weight.map((x) => x.y)} width={56} height={20} className="hide-sm" />{fmt(r.k.avgWeightG, 1)} g</span>
        {talla != null && <span className="cell-sub">{fmt(talla)} cam/lb</span>}
      </td>
      <td className="num hide-sm">{fmt(r.k.weeklyGrowthG, 2)}</td>
      <td className="num hide-sm">{vs ? <span className="delta" title={`Día ${vs.d}, frente a la referencia`}><span aria-hidden="true">{vs.diffG >= 0 ? "▲" : "▼"}</span> {vs.diffG >= 0 ? "+" : "−"}{fmt(Math.abs(vs.diffG), 1)} g</span> : <span className="muted">—</span>}</td>
      <td className="num hide-sm">{r.k.survivalPct == null ? "sin conteo" : `${fmt(r.k.survivalPct, 1)} %`}</td>
      <td className="num">{fmt(r.k.fcr, 2)}</td>
      <td className="num hide-sm">{fmt(r.k.biomassLb)} lb</td>
      <td className="num">
        {p.kind === "lista" ? <span className="status verde">Lista</span> : p.kind === "fecha" ? <>{fmtDate(p.date, { year: false })}<span className="cell-sub">{p.daysLeft === 0 ? "ya" : `en ${p.daysLeft} d`}</span></> : <span className="muted" title={p.reason}>—</span>}
      </td>
    </tr>
  );
}
